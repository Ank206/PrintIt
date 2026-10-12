# Decision Record 0016: Printer Selection Ordering and Daemon Worker Dispatch

- **Status:** AGREED
- **Date:** 2026-10-12
- **Decided by:** Lead Engineer & Project Owner
- **Reference:** [AI_CONTEXT.md](file:///home/anush-kapoor/Documents/PrintIt/AI_CONTEXT.md), [DDR 0015](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0015-pairing-bridge-and-daemon-identity.md)

---

## 1. Context & RCA
During initial live hardware verification with the physical Epson L380:
1. **Pending Job Stalling:** A print job (`5edb69f1-0111-4a73-bea0-2f57d7aa10f7`) remained in `PENDING` state on the frontend queue modal indefinitely, while the running daemon worker on Debian reported no activity.
2. **Printer ID Mismatch / Dual Pairing:**
   - The owner executed printer pairing multiple times during development, creating 3 rows in `public.printers` with the identical name `L380-Series`.
   - The active running daemon was authenticated with printer ID `47fe163e-378d-4364-870b-cefdd63bddac` (fingerprint `RK3C-CSK0-C9`), polling `rpc_claim_next_job` for that ID.
   - `fetchPrinters()` in `supabaseClient.ts` performed an unordered query (`SELECT * FROM printers`). PostgreSQL returned rows in default insertion order, causing the frontend to default to the oldest stale printer `f8310e04-93a4-48bf-8757-06e1dfeba24b`.
   - The browser encrypted the payload using the stale printer's public key and registered the job targeting `f8310e04...`.
   - The active daemon naturally never claimed the job because the job belonged to a different printer ID.
3. **Daemon Worker Method Name Discrepancy:**
   - In `apps/daemon/printit_daemon/worker.py`, `run_daemon_loop` attempted to invoke `worker.claim_and_process_job(...)`, but the method on `DaemonWorker` was defined as `process_job_payload(...)`.
   - If claimed, an `AttributeError` would have occurred during payload processing.

---

## 2. Decision & Remediation

### A. Active Printer Ordering & Deduplication
1. In `apps/web/src/services/supabaseClient.ts`, `fetchPrinters()` now explicitly orders printers by `last_seen_at DESC, nullsFirst: false`.
2. In `apps/web/src/App.tsx`, incoming printer records are deduplicated by `name`, retaining only the most recently active instance (the printer sending heartbeats).
3. The frontend automatically selects this active printer ID (`47fe163e...`), guaranteeing that submitted jobs target the currently running daemon and use its matching X25519 public key.

### B. Worker Dispatch Normalization
1. In `apps/daemon/printit_daemon/worker.py`, `run_daemon_loop` calls `worker.process_job_payload(...)`.
2. An alias `claim_and_process_job = process_job_payload` is added to `DaemonWorker` for complete API compatibility.

### C. Live Execution Flow
1. Restart the terminal worker so the updated Python code is active in memory.
2. Submitting a print in the browser encrypts directly to the active printer `47fe163e...`.
3. The worker claims the job via `rpc_claim_next_job`, decrypts in RAM (`/dev/shm`), and spools directly to CUPS queue `L380-Series`.
