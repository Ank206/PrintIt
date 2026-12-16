# Decision Record 0020: RLS Hardening, Peppered Edge Functions, Signed Blob Broker, and 80-Bit Fingerprints

- **Status:** AGREED
- **Date:** 2026-12-15
- **Decided by:** Lead Engineer & Project Owner
- **Updates / Supersedes Partially:** [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md) (re-introduces minimal Deno Edge Functions strictly for external peppering and Storage signed URLs; Web Push remains excluded), [DDR 0003](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0003-crypto-scheme.md), [DDR 0007](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0007-printer-membership-flow.md), [DDR 0015](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0015-pairing-bridge-and-daemon-identity.md)

---

## 1. Context

A security audit of the v1 database schema, daemon pairing/join pipeline, and browser client identified several gaps introduced during live-testing iterations and early design shortcuts:

1. **Over-permissive Development RLS (`20261012000003` / `0004` / `0005`):**
   - `anon` had `SELECT` on `public.printers`, `public.print_jobs`, `public.profiles`, and full upload/download/delete access on `storage.objects` (`print-job-vault`).
   - `rpc_submit_print_job` included `COALESCE(auth.uid(), v_printer.owner_id)` and granted `EXECUTE` to `anon`.
2. **Secret Hashes Exposed on `public.printers`:**
   - `join_code_hash` and `auth_token_hash` lived directly on `public.printers`, returned by PostgREST `.select('*')` queries.
3. **Pass-the-Hash on Join & Pairing Confirmation:**
   - `rpc_request_join_printer` and `rpc_confirm_pairing` accepted pre-computed hashes from clients (`p_candidate_hash`, `p_join_code_hash`, `p_device_code_hash`) rather than hashing secrets server-side.
   - Unsalted/DB-only SHA-256 of 60-bit join secrets is vulnerable to multi-target offline brute-forcing if the database leaks.
4. **Daemon Fingerprint Bug & Entropy Upgrade:**
   - `apps/daemon/printit_daemon/crypto.py` previously passed `nacl.hash.blake2b(..., digest_size=16)` without `RawEncoder`, encoding 32 ASCII hex bytes and truncating to ~26 bits of effective entropy instead of 50 bits.
   - Fixing `RawEncoder` changes all generated fingerprints anyway; upgrading from 10 Crockford chars (50 bits) to 16 chars (80 bits) prevents GPU key-collision attacks.
5. **Missing Client Key Pinning & Delayed-Approval Verification:**
   - `apps/web` did not pin verified `public_key` / `fingerprint` pairs per browser device or re-verify keys after delayed owner approval.

---

## 2. Decisions & Architecture

### A. Secret Isolation & Strict RLS
- Move `join_code_hash`, `pepper_version`, `join_code_updated_at`, and `auth_token_hash` into `public.printer_secrets` with RLS enabled and **zero** `SELECT`/`INSERT`/`UPDATE`/`DELETE` policies for `anon` or `authenticated`.
- Drop all `"Public ..."` / `"Allow anon ..."` development policies from `printers`, `print_jobs`, `profiles`, and `storage.objects`.
- Keep `print-job-vault` private: `authenticated` users only have `INSERT` restricted to `jobs/<auth.uid()>/...`. Zero `SELECT` or `DELETE` policies for `anon` or `authenticated`.
- Remove `COALESCE(auth.uid(), v_printer.owner_id)` from `rpc_submit_print_job` and revoke `EXECUTE` from `anon`.
- Revoke `EXECUTE` on hash-accepting RPCs (`rpc_confirm_pairing`, `rpc_request_join_printer`, `rpc_rotate_join_code`) from `PUBLIC`, `anon`, and `authenticated`; route pairing confirmation, joining, and rotation through Edge Functions calling `service_role`-only internal RPCs.

### B. Minimal Deno Edge Functions (No Web Push)
Re-introduce 4 focused Deno Edge Functions (Web Push remains removed per DDR 0019):
1. **`confirm-pairing`**: Accepts raw `device_code` and raw `secret_12` over TLS, verifies `SHA256(device_code)`, computes `HMAC-SHA256(JOIN_CODE_PEPPER, UPPER(secret_12))` using `pepper_version`, and creates the printer + `printer_secrets` row (with `UNIQUE (pepper_version, join_code_hash)` collision handling).
2. **`join-printer`**: Authenticates caller JWT, rate-limits by both `user_id` and client IP, normalizes `secret_12` (`O->0`, `I/L->1`), computes `HMAC-SHA256` across active pepper versions, creates `pending_approval` membership, returns `{ status, printer_id, printer_name, public_key }`, and returns a uniform error on any failure without logging raw secrets.
3. **`rotate-join-code`**: Authenticates the daemon via `printer_id` + `daemon_token` (constant-time SHA-256 comparison against `printer_secrets.auth_token_hash` + per-printer rate limit), HMAC-hashes the daemon-generated `new_secret_12`, and updates `printer_secrets`.
4. **`daemon-job-blobs`**: Signed-URL broker and blob purge endpoint for `worker.py`. Authenticates the daemon in constant time + rate-limits failures per `printer_id`. Reads `manifest_storage_path` and `file_storage_paths` strictly from `public.print_jobs` (never from request parameters), mints 60-second signed URLs for `claimed`/`printing` jobs, and deletes blobs on terminal states (`printed`, `failed`, `cancelled`, `expired`).
5. **`cancel-print-job`**: Allows an authenticated user to cancel their own `pending` job and immediately purge its encrypted blobs from `print-job-vault`.

### C. 80-Bit Fingerprints, Crockford Normalization, and Per-Device Key Pinning
- **Fingerprint Spec:** `BLAKE2b(public_key_bytes, digest_size=10, RawEncoder)` (80 bits) packed big-endian into exactly **16 Crockford Base32 characters** (`XXXX-XXXX-XXXX-XXXX`).
- **Join Code Spec:** `12 secret chars (60 bits) + 16 fingerprint chars (80 bits)` = **28 characters** (`XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`).
- **Typo Normalization:** Identical Crockford normalization (`strip whitespace/hyphens`, `uppercase`, `O -> 0`, `I -> 1`, `L -> 1`) across `@printit/shared`, `apps/daemon`, and Edge Functions.
- **Per-Device Key Pinning:** Browser saves `expectedFingerprint` at join time, verifies `computePublicKeyFingerprint(public_key)` immediately upon `join-printer` response (withdrawing the pending request via `DELETE` RLS policy if mismatched), re-verifies on delayed approval and before every job encryption, and refuses unpinned devices or key mismatches until verified locally.
