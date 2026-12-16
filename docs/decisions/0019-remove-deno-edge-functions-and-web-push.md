# Decision Record 0019: Remove Deno Edge Functions and Web Push Subsystem

- **Status:** AGREED
- **Date:** 2026-12-13
- **Decided by:** Lead Engineer & Project Owner
- **Supersedes (Partially):** [DDR 0004](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0004-notifications.md) (Web Push delivery), [DDR 0010](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0010-realtime-and-push-notification-pipeline.md) (Service Worker & `send-web-push` Edge Function)
- **Related Records:** [DDR 0001](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0001-backend-and-database.md), [DDR 0014](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0014-hardening-reconciliation-and-abuse-mitigation.md), [DDR 0015](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0015-pairing-bridge-and-daemon-identity.md)

---

## 1. Context

During architectural review, we evaluated the `supabase/functions/` directory and the background Web Push pipeline:

1. **No Core Dependency on Deno / Edge Functions:**
   - Pairing (`rpc_start_pairing`, `rpc_get_pairing_info`, `rpc_approve_pairing`, `rpc_poll_pairing`, `rpc_confirm_pairing`), membership (`rpc_request_join_printer`, `rpc_approve_member`, `rpc_remove_member`), job submission/leasing (`rpc_submit_print_job`, `rpc_claim_next_job`, `rpc_update_job_status`), and scheduled reconciliation (`pg_cron` + `storage_cleanup_queue`) already run entirely inside **PostgreSQL (`SECURITY DEFINER` RPCs and triggers)**.
   - The **only** file under `supabase/functions/` was `send-web-push/index.ts`, which was not invoked anywhere in the codebase and lacked full RFC 8291/8292 VAPID cryptographic signing and payload encryption.
2. **Operational & Maintenance Overhead:**
   - Maintaining a separate Deno runtime, `VAPID_PRIVATE_KEY` secret management, Supabase Database Webhooks, and a W3C Push Service Worker (`public/sw.js`) added complexity not needed for v1.
3. **AI-First Codebase Hygiene:**
   - Leaving stubbed Deno Edge Function code and unhooked Web Push toggles in the repository risks causing AI agents to assume Edge Functions are deployed or required for core workflows.

---

## 2. Options Considered

### Option 1: Remove Only `supabase/functions/`
- **Pros:** Minimal file deletion.
- **Cons:** Leaves dead Web Push UI (`ProfileModal` toggle), unused `pushNotifications.ts` / `sw.js`, and an unused `push_subscriptions` table in PostgreSQL.

### Option 2: Remove Deno Edge Functions and Entire Web Push Subsystem (Selected)
- **Pros:**
  - Zero dead code, zero Deno runtime dependency, and zero VAPID/webhook infrastructure required.
  - Keeps **Supabase Realtime** (`print_jobs` and `printer_events` Postgres Changes + in-app toast notifications) completely intact for live foreground status and hardware alerts.
  - Aligns all documentation (`AI_CONTEXT.md`, `README.md`, `docs/architecture/`) with the actual PostgreSQL-centric backend.
- **Cons:**
  - Background lock-screen notifications when the browser tab is closed are deferred until a future version (if ever needed).

### Option 3: Complete & Deploy `send-web-push` with VAPID Encryption
- **Pros:** Enables background mobile lock-screen notifications.
- **Cons:** Requires Deno deployment, VAPID key rotation, RFC 8291 encryption implementation, and external dashboard webhooks.

---

## 3. Decision

We adopt **Option 2: Remove Deno Edge Functions and the Web Push Subsystem**:

1. **Removed Deno Edge Functions:**
   - Deleted `supabase/functions/` (`send-web-push/index.ts`, `deno.d.ts`, `deno.json`, `tsconfig.json`).
   - PrintIt backend logic consists exclusively of **PostgreSQL tables, RLS policies, `SECURITY DEFINER` RPCs, `pg_cron` jobs, and Supabase Storage/Auth/Realtime**.
2. **Removed Web Push Client & Table:**
   - Deleted `apps/web/src/services/pushNotifications.ts` and `apps/web/public/sw.js`.
   - Removed the Push Notifications toggle from `ProfileModal.tsx` and push state/handlers from `App.tsx`.
   - Dropped `public.push_subscriptions` via migration `20261213000001_remove_push_subscriptions.sql` and removed it from `supabase/full_schema.sql`.
   - Trimmed Web Push subscription/payload schemas from `@printit/shared`, keeping `printerHardwareEventSchema`, `hardwareEventTypeSchema`, and `eventSeveritySchema` for Realtime hardware alerts.
3. **Preserved Live Realtime Notifications:**
   - `printer_events`, `supabase_realtime` publication (`print_jobs` and `printer_events`), `rpc_report_printer_event`, `apps/web/src/services/realtime.ts`, and `ToastNotification.tsx` remain active for real-time in-app job status and hardware error alerts.
