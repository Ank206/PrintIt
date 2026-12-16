# Architecture 02: PostgreSQL Data Model & Security Schema

*Last updated: 2026-12-13*

## 1. Relational Entity Overview

```mermaid
erDiagram
    USERS ||--|| PROFILES : has
    USERS ||--o{ PRINTERS : owns
    PRINTERS ||--o{ PRINTER_MEMBERS : includes
    USERS ||--o{ PRINTER_MEMBERS : joins
    PRINTERS ||--o{ PRINT_JOBS : executes
    USERS ||--o{ PRINT_JOBS : submits
    PRINTERS ||--o{ PAIRING_SESSIONS : pairs
```

---

## 2. Table Specifications

### 2.1 `profiles`
User identity and printing profile.
```sql
CREATE TABLE public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    phone TEXT, -- Optional, self-entered and unverified
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT username_case_insensitive_unique UNIQUE (LOWER(username)),
    CONSTRAINT display_name_case_insensitive_unique UNIQUE (LOWER(display_name)),
    CONSTRAINT username_length CHECK (char_length(username) BETWEEN 3 AND 30),
    CONSTRAINT display_name_length CHECK (char_length(display_name) BETWEEN 2 AND 50)
);
```

### 2.2 `printers`
Registered physical printers linked to an owner.
```sql
CREATE TABLE public.printers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'Epson L380',
    public_key TEXT NOT NULL, -- 32-byte base64 X25519 public key
    key_fingerprint TEXT NOT NULL, -- 10-char BLAKE2b/SHA-256 fingerprint
    key_version INT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline', 'paused')),
    join_code_hash TEXT NOT NULL, -- Argon2id hash of the random 12-char part
    join_code_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    daemon_version TEXT,
    supported_schemas INT[] DEFAULT '{1}',
    capabilities JSONB NOT NULL DEFAULT '{"color": true, "duplex": false, "paper_sizes": ["A4"]}'::jsonb,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 2.3 `printer_pairings` (Short-lived setup flow)
Ephemeral pairing records for RFC 8628 device flow.
```sql
CREATE TABLE public.printer_pairings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_code_hash TEXT NOT NULL UNIQUE, -- SHA-256 of 256-bit secret held by CLI
    user_code TEXT NOT NULL UNIQUE, -- 8-char Crockford base32 (e.g. K7QM-2XPD)
    public_key TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    printer_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved_by_user', 'confirmed_by_daemon', 'expired')),
    approved_by_user_id UUID REFERENCES auth.users(id),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '10 minutes'),
    attempt_count INT NOT NULL DEFAULT 0,
    client_ip INET,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 2.4 `printer_members`
User membership records for gated printer access.
```sql
CREATE TABLE public.printer_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    printer_id UUID NOT NULL REFERENCES public.printers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'active', 'rejected', 'removed')),
    pinned_key_fingerprint TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_at TIMESTAMPTZ,
    approved_by UUID REFERENCES auth.users(id),
    CONSTRAINT unique_printer_user UNIQUE (printer_id, user_id)
);
```

### 2.5 `print_jobs`
Print job queue with immutable snapshot fields and atomic leases.
```sql
CREATE TABLE public.print_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    printer_id UUID NOT NULL REFERENCES public.printers(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    
    -- Immutable user snapshots written by server function at submission
    owner_snapshot_name TEXT NOT NULL,
    owner_snapshot_phone TEXT, -- Populated only if user opted in
    
    -- Routing & compatibility
    schema_version INT NOT NULL DEFAULT 1,
    key_version INT NOT NULL DEFAULT 1,
    
    -- State machine
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'claimed', 'printing', 'printed', 'failed', 'cancelled', 'expired', 'delayed')
    ),
    lease_expires_at TIMESTAMPTZ,
    claimed_at TIMESTAMPTZ,
    
    -- E2EE references
    wrapped_job_key TEXT NOT NULL, -- Encrypted to printer's public key
    manifest_storage_path TEXT NOT NULL,
    file_storage_paths TEXT[] NOT NULL,
    file_count INT NOT NULL,
    total_cipher_bytes BIGINT NOT NULL,
    
    -- Errors & audit
    error_code TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_jobs_pending ON public.print_jobs (printer_id, status) WHERE status = 'pending';
CREATE INDEX idx_jobs_user ON public.print_jobs (user_id, created_at DESC);
CREATE INDEX idx_jobs_lease_expiry ON public.print_jobs (status, lease_expires_at) WHERE status = 'claimed';
```

---

## 3. RLS and Security Access Control Strategy

1. **Direct client table mutations restricted:**
   - Clients CANNOT directly insert into `print_jobs`. Jobs must be created through the `rpc_submit_print_job()` PostgreSQL `SECURITY DEFINER` function which validates active membership and creates the immutable user snapshots.
   - Clients CANNOT update `status`, `lease_expires_at`, or `claimed_at` on `print_jobs`.
   - Clients can only update `status = 'cancelled'` on their own jobs IF current status is `pending`.

2. **Daemon Access:**
   - The daemon authenticates with a Supabase Auth token containing custom claims: `auth.jwt() -> 'app_metadata' ->> 'role' = 'printer'`.
   - The daemon can only query and transition jobs where `printer_id = (auth.jwt() -> 'app_metadata' ->> 'printer_id')::uuid`.

3. **Storage Bucket Rules:**
   - Bucket: `print-blobs` (Private).
   - INSERT: Authenticated users can upload encrypted blobs with path prefix `jobs/{job_id}/` only for their own active job session.
   - SELECT: Only the authorized target daemon or submitting user can download.
   - DELETE: Strictly reserved for backend cleanup / service role or storage reconciliation.
