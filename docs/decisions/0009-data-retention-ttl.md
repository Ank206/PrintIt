# Decision Record 0009: Data Retention & Job Expiry (TTL)

- **Status:** AGREED
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner

---

## Context
Encrypted print blobs must not linger indefinitely in Supabase Storage. We need clear retention rules for both successfully printed jobs and stranded/unprinted jobs when printers are offline.

---

## Decision
We chose **Option 2: 72-Hour (3-Day) Expiry TTL**.

---

## Lifecycle Specification

### 1. Successful / Cancelled Jobs
- As soon as a job reaches a terminal state (`printed` or `cancelled`), a PostgreSQL trigger (`handle_job_terminal_cleanup`) stages `[manifest_storage_path] || file_storage_paths` in `storage_cleanup_queue` for storage purge (implemented in Milestone 7 / [DDR 0014](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0014-hardening-reconciliation-and-abuse-mitigation.md); Deno Edge Functions are not used per [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md)).

### 2. Unclaimed / Stranded Jobs (72-Hour TTL)
- If a job remains in `pending` or `delayed` state for more than **72 hours** (e.g. printer powered off over a weekend or holiday):
  - `pg_cron` marks the job status as `expired` and triggers `storage_cleanup_queue` staging.
  - The submitting user receives an in-app Realtime notice if connected.

### 3. Local SQLite Daemon Journal Retention
- The daemon keeps its local SQLite journal rows (job ID, CUPS job ID, status, timestamps) for **30 days** to ensure at-most-once delivery and prevent replaying old jobs across daemon restarts.
- The daemon prunes journal entries older than 30 days during startup and routine maintenance.
