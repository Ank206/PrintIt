# Architecture 05: Threat Model & Security Mitigations

*Last updated: 2026-12-13*

## Security Matrix: 23 Threat Cases & Mitigations

This matrix directly implements and verifies the security cases defined in Section 8 of the product brief.

| # | Threat / Case | Severity | Urgency | Architectural Mitigation | Verification / Test |
|---|---|---|---|---|---|
| 1 | **Fake printer key returned at join** | Critical | v1 | Join code includes 10-char public key fingerprint. Client verifies BLAKE2b hash locally before saving, pins it, and alerts on mismatch. | Unit test verifying invalid fingerprint rejection in web crypto client. |
| 2 | **Storage or database breach** | High | v1 | End-to-end encryption. All file blobs and manifest encrypted with XChaCha20-Poly1305. Cloud storage holds zero readable data. | Inspection test verifying all objects in `print-blobs` bucket are opaque ciphertext. |
| 3 | **Files swapped, dropped, or moved between jobs** | High | v1 | Encrypted manifest binds per-file SHA-256 hashes, file count, and ordering. `jobId` + `printerId` enforced as Additional Authenticated Data (AAD) on all blobs. | Negative test: daemon rejects blobs when AAD does not match current `jobId`. |
| 4 | **Replay of an old job** | Medium | v1 | Local SQLite journal tracks `job_id` with unique constraint. 72-hour server TTL on jobs. Replay attempts discarded. | Test: feed duplicate `job_id` to daemon; verify rejection and no CUPS submission. |
| 5 | **Impersonating user or display name** | High | v1 | User identity derived strictly from verified JWT (`auth.uid()`). Display name snapshot written by server function, not user payload. Unique case-insensitive names in PostgreSQL. | SQL constraint test + RPC injection test attempting to spoof snapshot. |
| 6 | **Role escalation** | Critical | v1 | Role claims stored in `app_metadata` and `SECURITY DEFINER` RPCs + Postgres RLS block direct client writes to roles or memberships. | RLS negative tests attempting client-side role updates. |
| 7 | **Fake status updates** | Medium | v1 | DB triggers & functions restrict transitions (`printing`, `printed`, `failed`) exclusively to `role = 'printer'` matching `printer_id`. | Negative test: normal authenticated user attempts to mark job `printed`. |
| 8 | **Join code guessed or leaked** | High | v1 | Server stores only Argon2id hash of random part. Cloudflare Turnstile bot verification + PostgreSQL attempt counter table (rate limit per IP). Owner can rotate via `--new-code`. | Automated rate-limit test: 5 wrong attempts trigger exponential cooldown. |
| 9 | **Removed member retains access** | Medium | v1 | Active membership checked atomically at job creation and re-checked by daemon before print submission. Member removal automatically cancels pending jobs. | Integration test: remove member while job is pending; assert job cancels. |
| 10 | **Double claim or duplicate print** | Medium | v1 | Atomic SQL lease (`UPDATE ... WHERE status = 'pending' RETURNING *`). Daemon checks SQLite journal before spooling. | Concurrency test: simulate two daemons claiming the same job simultaneously. |
| 11 | **Stuck or withheld jobs** | Med | v1 | 2-minute leases with auto-expiration back to `pending`. 72-hour TTL expiration. User cancellation available for pending jobs. | Integration test: simulate daemon kill after claim; verify job returns to `pending`. |
| 12 | **Malicious or oversized uploads** | High | v1 | Strict 25 MB per-file limit enforced client-side, in Storage RLS, and on daemon. Daemon parses images with Pillow in sandboxed `/dev/shm` under unprivileged Linux user. | Test uploading 30 MB file and invalid corrupt JPEG image. |
| 13 | **Malicious document macros** | High | v2 | PDF only in v1. Complex DOCX/macro formats explicitly deferred to v2 sandboxing. | Mime-type and magic-byte validation rejecting non-PDF documents. |
| 14 | **Stolen printer device credentials** | High | v1 | Scoped device credentials (`role: 'printer'`, bound to `printer_id`). Cannot access other printers or user profiles. Owner can revoke printer in web app. | Test daemon JWT attempting to read other printers' jobs. |
| 15 | **Plaintext left on laptop disk** | High | v1 | Private key permissions strictly `0600` in `0700` directory. Files decrypted only into `/dev/shm` (RAM). CUPS `PreserveJobFiles No`. | Linux file audit asserting `/dev/shm` clean after print execution. |
| 16 | **Lost or replaced private key** | Medium | v1 | Key replacement bumps `key_version`. Daemon warns owner. Old pending jobs fail gracefully; users re-join with new code. | Test key rotation flow and graceful failure of old pending jobs. |
| 17 | **Spam or cost abuse** | Medium | v1 | Per-user rate limits, copy caps (max 5 copies), owner approval queue, and owner member removal. | UI and server validation capping copies to 5. |
| 18 | **Weak or unverified accounts** | Medium | v1 | Supabase Auth email verification required. Minimum password strength rules. | Test unverified user attempting to join printer. |
| 19 | **Encrypted files orphaned in storage** | Medium | v1 | Storage API deletes files immediately upon `printed` or `cancelled`. `pg_cron` purges files for `expired` jobs (> 72h). | Storage audit test verifying zero files remain for terminal jobs. |
| 20 | **Metadata leakage** | Low | v1 | Original filenames stored inside encrypted manifest only. Generic notification strings (*"Your print is ready"*). | Inspection of plaintext database rows and push notifications. |
| 21 | **Compromised web app host** | Critical | v1 | Out-of-band: 2FA on Cloudflare, strict CSP headers, subresource integrity. Documented as a boundary limit of web apps. | Security audit of CSP headers and build supply chain. |
| 22 | **Wrong person picks up sheets** | Low/Med | v1 | Margin footer stamp with display name and phone number printed on the page. | Visual print test verifying margin footer stamp on A4 sheet. |
| 23 | **Offensive data in name or phone** | Low | v1 | Length limits (display name 2-50 chars), opt-in toggle per job, phone labeled as unverified self-entered. | Input sanitization and opt-in toggle test. |
