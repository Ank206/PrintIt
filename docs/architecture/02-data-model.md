# Architecture 02: PostgreSQL Data Model & Security Schema

*Last updated: 2026-12-19*

## 1. Relational Entity Overview

```mermaid
erDiagram
    USERS ||--|| PROFILES : has
    USERS ||--o{ PRINTERS : owns
    PRINTERS ||--|| PRINTER_SECRETS : isolates
    PRINTERS ||--o{ PRINTER_MEMBERS : includes
    USERS ||--o{ PRINTER_MEMBERS : joins
    PRINTERS ||--o{ PRINT_JOBS : executes
    USERS ||--o{ PRINT_JOBS : submits
    PRINTERS ||--o{ PRINTER_EVENTS : emits
    PRINTERS ||--o{ PAIRING_SESSIONS : pairs
```

---

## 2. Table Specifications

### 2.1 `profiles`
User identity and printing profile (`SELECT` restricted to `id = auth.uid()`; case-insensitive unique indexes on `LOWER(username)` and `LOWER(display_name)`).
```sql
CREATE TABLE public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    phone TEXT, -- Optional, self-entered and unverified
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Unique indexes: idx_profiles_lower_username, idx_profiles_lower_display_name
```

### 2.2 `printers`
Registered physical printers linked to an owner (zero secret hashes stored on this table).
```sql
CREATE TABLE public.printers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'Epson L380',
    public_key TEXT NOT NULL, -- 32-byte base64 X25519 public key
    key_fingerprint TEXT NOT NULL, -- 16-char (80-bit) BLAKE2b fingerprint (XXXX-XXXX-XXXX-XXXX)
    key_version INT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline', 'paused')),
    daemon_version TEXT,
    supported_schemas INT[] DEFAULT '{1}',
    capabilities JSONB NOT NULL DEFAULT '{"color": true, "duplex": false, "paper_sizes": ["A4"]}'::jsonb,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 2.3 `printer_secrets` (Isolated Secret Table)
Zero `SELECT`/`INSERT`/`UPDATE`/`DELETE` policies or grants for `anon` or `authenticated` (`service_role` and `SECURITY DEFINER` RPCs only).
```sql
CREATE TABLE public.printer_secrets (
    printer_id UUID PRIMARY KEY REFERENCES public.printers(id) ON DELETE CASCADE,
    join_code_hash TEXT NOT NULL, -- HMAC-SHA256(JOIN_CODE_PEPPER, secret_12)
    pepper_version INT NOT NULL DEFAULT 1,
    join_code_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    auth_token_hash TEXT, -- SHA-256 of 256-bit daemon_token
    CONSTRAINT unique_pepper_join_hash UNIQUE (pepper_version, join_code_hash)
);
```

### 2.4 `printer_pairings` (Short-lived setup flow)
Ephemeral pairing records for RFC 8628 device flow (zero `anon`/`authenticated` `SELECT` policies; accessed via `SECURITY DEFINER` RPCs).
```sql
CREATE TABLE public.printer_pairings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_code_hash TEXT NOT NULL UNIQUE,
    user_code TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    printer_name TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'Epson L380',
    capabilities JSONB NOT NULL DEFAULT '{"color": true, "duplex": false, "paper_sizes": ["A4"]}'::jsonb,
    daemon_token_hash TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved_by_user', 'confirmed_by_daemon', 'expired')),
    approved_by_user_id UUID REFERENCES auth.users(id),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '10 minutes'),
    attempt_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 2.5 `printer_members`
User membership records for gated printer access (`status IN ('pending_approval', 'active', 'rejected', 'removed')`). Owners manage requests via `rpc_list_printer_members`, `rpc_approve_member`, `rpc_reject_member`, and `rpc_remove_member`.

### 2.6 `print_jobs`
Print job queue with immutable snapshot fields, `printed_at`, and atomic leases.
```sql
CREATE TABLE public.print_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    printer_id UUID NOT NULL REFERENCES public.printers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    owner_snapshot_name TEXT NOT NULL,
    owner_snapshot_phone TEXT,
    schema_version INT NOT NULL DEFAULT 1,
    key_version INT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'claimed', 'printing', 'printed', 'failed', 'cancelled', 'expired', 'delayed')
    ),
    lease_expires_at TIMESTAMPTZ,
    claimed_at TIMESTAMPTZ,
    printed_at TIMESTAMPTZ,
    wrapped_job_key TEXT NOT NULL,
    manifest_storage_path TEXT NOT NULL,
    file_storage_paths TEXT[] NOT NULL,
    file_count INT NOT NULL,
    total_cipher_bytes BIGINT NOT NULL,
    error_code TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 2.7 `printer_events` & Internal Security/Cleanup Tables
- **`printer_events`**: Hardware alerts (`paper_jam`, `out_of_paper`, `door_open`, `offline`, `resumed`, `low_ink`), readable by the printer owner (`is_current_user_printer_owner`) or `active` members (`is_current_user_active_printer_member`).
- **`security_attempt_counters`**, **`storage_cleanup_queue`**, **`join_code_attempts`**: RLS enabled with all `PUBLIC`/`anon`/`authenticated` privileges revoked (`service_role` and `SECURITY DEFINER` triggers/RPCs only).

---

## 3. RLS & Security Access Control Strategy

1. **Zero `anon` Table Privileges:** All `anon` privileges on `public` tables are revoked; `rpc_submit_print_job`, `rpc_get_pairing_info`, and `rpc_approve_pairing` require `auth.uid() IS NOT NULL`.
2. **Circular RLS Recursion Prevention (`42P17`):** Cross-table checks between `printers`, `printer_members`, and `printer_events` run through `SECURITY DEFINER` helpers (`is_current_user_printer_member`, `is_current_user_printer_owner`, `is_current_user_active_printer_member`).
3. **Direct Client Mutations Blocked:** `authenticated` has no `INSERT`/`UPDATE`/`DELETE` grants on `print_jobs` and no `INSERT`/`UPDATE` grants on `printer_members` (only `DELETE` on own `pending_approval` row if client key-pinning verification fails). Job submission (`rpc_submit_print_job`) and cancellation (`cancel-print-job` Edge Function / `rpc_cancel_job`) are server-enforced.
4. **Daemon Access:** The daemon authenticates via `(p_printer_id, p_daemon_token)` checked against `printer_secrets.auth_token_hash` inside `SECURITY DEFINER` RPCs (`rpc_claim_next_job`, `rpc_update_job_status`, `rpc_heartbeat_printer`, `rpc_report_printer_event`) and in constant time inside Edge Functions (`daemon-job-blobs`, `rotate-join-code`).
5. **Private Storage Bucket (`print-job-vault`):**
   - `INSERT`: `authenticated` users can upload strictly under `jobs/<auth.uid()>/...` (`upsert: false`).
   - `SELECT` / `UPDATE` / `DELETE`: Zero client policies. Downloads and deletions happen solely via `daemon-job-blobs` (60s signed URLs + immediate purge) and `cancel-print-job`.
