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
- As soon as a job reaches a terminal state (`printed` or `cancelled`), an Edge Function immediately invokes the Supabase Storage API (`storage.from('print-blobs').remove([manifestPath, ...filePaths])`) to purge all encrypted ciphertext.

### 2. Unclaimed / Stranded Jobs (72-Hour TTL)
- If a job remains in `pending` or `delayed` state for more than **72 hours** (e.g. printer powered off over a weekend or holiday):
  - `pg_cron` marks the job status as `expired`.
  - An Edge Function purges all associated encrypted files from Supabase Storage.
  - The submitting user receives an in-app notice that their job expired unprinted.

### 3. Local SQLite Daemon Journal Retention
- The daemon keeps its local SQLite journal rows (job ID, CUPS job ID, status, timestamps) for **30 days** to ensure at-most-once delivery and prevent replaying old jobs across daemon restarts.
- The daemon prunes journal entries older than 30 days during startup and routine maintenance.
