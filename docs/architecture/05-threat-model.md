# Architecture 05: Threat Model & Security Mitigations

*Last updated: 2026-12-19*

## Security Matrix: 23 Threat Cases & Mitigations

| # | Threat / Case | Severity | Urgency | Architectural Mitigation | Verification / Test |
|---|---|---|---|---|---|
| 1 | **Fake printer key returned at join** | Critical | v1 | 28-char join code embeds 16-char (80-bit) BLAKE2b `RawEncoder` fingerprint. Browser verifies `public_key` locally, pins per device (`keyPinning.ts`), withdraws request on mismatch, and re-verifies before every encryption. | `fingerprint.test.ts`, `joinCode.test.ts`, `threatMatrix.test.ts`. |
| 2 | **Storage or database breach** | High | v1 | E2EE with XChaCha20-Poly1305 + X25519 sealed box. `print-job-vault` holds opaque ciphertext (`upsert: false`); `printer_secrets` holds only HMAC-SHA256 hashes (external `JOIN_CODE_PEPPER`). | `encryption.test.ts`, `test_cross_language.py`, `test_anon_lockdown_and_rls.sql`. |
| 3 | **Files swapped, dropped, or moved between jobs** | High | v1 | Encrypted manifest binds per-file SHA-256 hashes, file count, and ordering. `jobId` + `printerId` + `fileIndex` bound in AEAD AAD. | `test_decryptor.py`, `test_threat_matrix.py`. |
| 4 | **Replay of an old job** | Medium | v1 | Local SQLite journal (`journal.db`) tracks `job_id` uniquely (`is_job_already_processed`). Server 72-hour TTL expires stale jobs. | `test_journal.py`, `test_threat_matrix.py`. |
| 5 | **Impersonating user or enumerating profiles** | High | v1 | Identity derived from verified `auth.uid()`. `profiles` `SELECT` restricted to `id = auth.uid()`; `is_username_available` / `is_display_name_available` revoked from `anon`/`authenticated`; `owner_snapshot_name` written server-side. | `test_profiles.sql`, `20261218000001`, `securityLockdown.test.ts`. |
| 6 | **Role / privilege escalation** | Critical | v1 | `anon` has zero table privileges; `authenticated` has no direct write grants on `print_jobs` or `printer_members`; `printer_secrets` and internal tables locked to `service_role`. | `test_anon_lockdown_and_rls.sql`, `securityLockdown.test.ts`. |
| 7 | **Fake status updates** | Medium | v1 | `rpc_update_job_status`, `rpc_heartbeat_printer`, and `rpc_report_printer_event` verify `p_daemon_token` SHA-256 against `printer_secrets.auth_token_hash` inside `SECURITY DEFINER` RPCs. | `test_worker_broker.py`, `20261215000001`, `20261217000001`. |
| 8 | **Join code guessed or leaked** | High | v1 | `join-printer` Edge Function computes `HMAC-SHA256(JOIN_CODE_PEPPER, secret_12)`, rate-limits by user ID + client IP (`join_code_attempts`, 5 failures / 15m), and returns uniform errors. Owner rotates via `--rotate-code`. | `test_setup.py`, `20261215000001`. |
| 9 | **Removed member retains access** | Medium | v1 | Active membership checked at `rpc_submit_print_job` and re-checked at `rpc_claim_next_job`; `rpc_remove_member` cancels pending/claimed jobs. | `20261010000002`, `20261215000001`. |
| 10 | **Double claim or duplicate print** | Medium | v1 | Atomic SQL `FOR UPDATE SKIP LOCKED` claim + local SQLite WAL journal idempotency. | `test_journal.py`, `20261215000001`. |
| 11 | **Stuck or withheld jobs** | Med | v1 | 5-minute claim leases auto-reset to `pending` via `pg_cron`. 72-hour TTL expiration. User cancellation via `cancel-print-job` Edge Function. | `20261011000001`, `20261215000001`. |
| 12 | **Malicious or oversized uploads** | High | v1 | 25 MB per-file / 100 MB total caps enforced in schemas and `rpc_submit_print_job` (max 4 files). Daemon parses images in RAM. | `threatMatrix.test.ts`, `20261215000001`. |
| 13 | **Malicious document macros** | High | v2 | PDF only in v1; complex office formats deferred to v2 sandboxing. | `DocumentsTab.tsx` file type checks. |
| 14 | **Stolen printer device credentials** | High | v1 | Per-printer 256-bit `daemon_token` scoped strictly to its own `printer_id`; failed auth attempts rate-limited in `security_attempt_counters` inside `verifyDaemonAuth`. | `supabase/functions/_shared/security.ts`. |
| 15 | **Plaintext left on laptop disk** | High | v1 | Private key created atomically (`os.open(..., 0o600)`) in `0700` dir and verified via `load_private_key()` on startup. Temp PDFs written to `/dev/shm` and unlinked in `finally`. | `test_crypto.py`, `securityLockdown.test.ts`. |
| 16 | **Lost or replaced private key** | Medium | v1 | Re-running `setup.py` warns operator, creates a new keypair/printer record; `key_version` mismatch rejects stale clients cleanly. | `setup.py`, `rpc_submit_print_job`. |
| 17 | **Spam or cost abuse** | Medium | v1 | Pending job queue cap (`10`), copy cap (`<= 5`), owner approval queue, and member removal. | `threatMatrix.test.ts`, `20261215000001`. |
| 18 | **Weak or unverified accounts** | Medium | v1 | Email + Password (min 8 chars) with mandatory email confirmation (`isUserEmailConfirmed` checked in `App.tsx`, `supabaseClient.ts`, `join-printer`, and `cancel-print-job`). | `securityLockdown.test.ts`. |
| 19 | **Encrypted files orphaned in storage** | Medium | v1 | `daemon-job-blobs` (`purge`) and `cancel-print-job` delete blobs immediately on terminal state; `handle_job_terminal_cleanup` trigger stages paths in `storage_cleanup_queue`. | `test_worker_broker.py`, `20261215000001`. |
| 20 | **Metadata leakage** | Low | v1 | Original filenames live inside the encrypted manifest only; public rows hold only storage paths and generic status. | `threatMatrix.test.ts`. |
| 21 | **Compromised web app host / clickjacking** | Critical | v1 | Strict Cloudflare `_headers` (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `CSP` with `frame-ancestors 'none'`). | `apps/web/public/_headers`, `securityLockdown.test.ts`. |
| 22 | **Wrong person picks up sheets** | Low/Med | v1 | Opt-in margin footer stamp with display name, optional phone, and date outside photo slots. | `test_composer.py`. |
| 23 | **Offensive data in name or phone** | Low | v1 | Zod + PostgreSQL regex/length constraints (`username`, `display_name`, `phone`), opt-in phone stamp toggle. | `profile.test.ts`, `test_profiles.sql`. |
