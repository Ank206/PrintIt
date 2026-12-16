# Decision Record 0014: Hardening, Background Reconciliation & Abuse Mitigation

- **Status:** AGREED
- **Date:** 2026-10-11
- **Decided by:** Lead Engineer & Project Owner
- **Reference:** [AI_CONTEXT.md](file:///home/anush-kapoor/Documents/PrintIt/AI_CONTEXT.md), [docs/architecture/05-threat-model.md](file:///home/anush-kapoor/Documents/PrintIt/docs/architecture/05-threat-model.md)

---

## 1. Context
In Milestones 1 through 6, PrintIt's core end-to-end encryption pipeline, web client, and printing daemon were built and tested. Milestone 7 hardens the production infrastructure against real-world failures, network partitioning, brute-force attacks, and abandoned storage artifacts:
1. **Unrecovered claims:** If a printer daemon crashes mid-job or loses power, a claimed job must not remain permanently locked.
2. **Abandoned jobs (TTL):** Unprinted jobs left in `pending` must expire after 72 hours.
3. **Printer liveness:** A printer whose laptop is closed or turned off must automatically transition from `online` to `offline` after 90 seconds without a heartbeat.
4. **Join code brute-force defense:** Joining a printer requires entering a 22-character code; repeated guessing attempts must trigger rate limiting and cooldowns.
5. **Storage purge guarantee:** All encrypted blobs for terminal jobs (`printed`, `cancelled`, `expired`) must be purged from cloud storage with a zero-leak safety net.

---

## 2. Decision & Architecture

### A. Database Reconciliation & Housekeeping (`pg_cron`)
1. **Stale Claim Recovery (`cron_reconcile_expired_leases`):**
   - Runs every 1 minute.
   - Finds jobs where `status = 'claimed'` and `lease_expires_at < NOW()`.
   - Transitions them back to `status = 'pending'`, resetting `lease_expires_at = NULL` and `claimed_at = NULL`.
2. **72-Hour Job Expiration (`cron_reconcile_expired_jobs_ttl`):**
   - Runs every 10 minutes.
   - Finds jobs where `status IN ('pending', 'claimed')` and `created_at < NOW() - INTERVAL '72 hours'`.
   - Transitions them to `status = 'expired'`.
3. **Heartbeat Tracking (`cron_reconcile_printer_heartbeats` & `rpc_heartbeat_printer`):**
   - Daemon issues `rpc_heartbeat_printer` every 30 seconds to update `last_seen_at = NOW()` and `status = 'online'`.
   - Reconciler runs every 1 minute. Printers with `status = 'online'` and `last_seen_at < NOW() - INTERVAL '90 seconds'` are marked `status = 'offline'`.

### B. Storage Purge Safety Net
- A database trigger on `print_jobs` detects transitions to terminal states (`printed`, `cancelled`, `expired`).
- On transition, an entry is added to `storage_cleanup_queue` with the `manifest_storage_path` and `file_storage_paths`.
- A storage reconciliation worker or privileged Storage cleanup job processes `storage_cleanup_queue` to delete objects from Supabase Storage and mark them purged (Deno Edge Functions are not used per [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md)).

### C. Join Code Rate Limiting & Bot Mitigation
- A dedicated tracking table `join_code_attempts` logs attempts by user ID and IP address.
- `rpc_request_join_printer` queries attempts in the last 15 minutes.
- If failed attempts >= 5, the request is rejected with `Rate limit exceeded: 5 failed attempts in 15 minutes`.
- Successful joins clear prior failures for that user/IP.

---

## 3. Threat Model Mapping
This decision satisfies and enables verification for Threat Cases 4, 7, 8, 10, 11, and 19 in `docs/architecture/05-threat-model.md`.
