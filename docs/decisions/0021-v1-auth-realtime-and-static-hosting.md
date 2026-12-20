# Decision Record 0021: v1 Auth Flow, Hardened Realtime WebSockets, SQL RLS Fixes, and Cloudflare Static Hosting

- **Status:** AGREED
- **Date:** 2026-12-17
- **Decided by:** Lead Engineer & Project Owner
- **Related Records:** [DDR 0001](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0001-backend-and-database.md), [DDR 0004](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0004-notifications.md), [DDR 0010](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0010-realtime-and-push-notification-pipeline.md), [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md), [DDR 0020](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0020-rls-hardening-edge-functions-and-80bit-fingerprints.md)

---

## 1. Context

Ahead of PrintIt v1 release and static web deployment, four operational and security refinements required sign-off:

1. **Authentication Flow:** `LoginScreen.tsx` previously only offered `signInWithOtp` + 6-digit `verifyEmailOtp`, whereas Supabase's default email flow sends a magic link and v1 requires Email + Password with mandatory email confirmation.
2. **Live Status Transport:** `realtime.ts` subscribed to unfiltered `postgres_changes` WebSocket channels on app mount (before user authentication) and without cleaning up/re-scoping per authenticated user.
3. **Database RLS & Grants Audit:** Auditing earlier migrations alongside `20261215000001` revealed that `printer_events` checked `pm.status = 'approved'` instead of `'active'`, and `20261012000004` had left `INSERT`/`UPDATE` grants on `print_jobs` and `INSERT` on `printer_members` for `authenticated`.
4. **Static Web Hosting:** Cloudflare is transitioning new static deployments toward **Cloudflare Workers with Static Assets** (`wrangler.jsonc`) while keeping Cloudflare Pages in maintenance mode.

---

## 2. Decisions

### A. Email + Password Primary Auth + Magic Link Fallback (No OTP Input)
- **Primary:** Email + Password (`signUp` and `signInWithPassword`) with mandatory email confirmation (`email_confirmed_at` verified, resend confirmation flow, and password reset via `resetPasswordForEmail` + `PASSWORD_RECOVERY` handling).
- **Fallback:** Passwordless **Magic Link** (`signInWithOtp` with `emailRedirectTo`, removing the unused 6-digit OTP code input and `verifyEmailOtp`).
- **Custom SMTP:** Deferred for v1; Supabase built-in auth emailer is used initially while Email + Password serves as the primary login path.

### B. Keep Hardened Supabase Realtime WebSockets for v1
- Keep Supabase Realtime WebSockets (`realtime.ts`) for v1 instead of rewriting to Smart Polling now.
- **Security & Lifecycle Hardening:**
  - Do **not** subscribe to Postgres Changes as `anon` before sign-in; pass `userId` and subscribe only after a confirmed `authenticated` session is active, tearing down channels on sign-out or user switch.
  - Filter `print_jobs` Realtime subscription strictly with `user_id=eq.${userId}`.
  - Resolve printer names by `update.printerId` / `alert.printerId` instead of relying on the currently selected printer, and deduplicate consecutive identical status toasts.
- **Future Work:** Introducing **Smart Polling** (with visibility-aware intervals and reconnect reconciliation) and **Push Notifications** is documented in [docs/ROADMAP.md](file:///home/anush-kapoor/Documents/PrintIt/docs/ROADMAP.md).

### C. SQL RLS, Profiles Privacy & Storage Fixes (`20261217000001`, `20261218000001`, `20261218000002`)
- Update `"Printer members and owners can read printer events"` on `public.printer_events` to check `pm.status = 'active'` (via `public.is_current_user_active_printer_member(printer_id)`) and `public.is_current_user_printer_owner(printer_id)`, and support `p_daemon_token` in `rpc_report_printer_event`.
- Explicitly `REVOKE INSERT, UPDATE, DELETE ON public.print_jobs FROM authenticated` and `REVOKE INSERT, UPDATE ON public.printer_members FROM authenticated`, and ensure `service_role` has `GRANT ALL` across all `public` tables (`20261218000002`) plus `printed_at TIMESTAMPTZ` on `print_jobs`.
- Enable RLS and revoke `PUBLIC, anon, authenticated` access on internal tables (`security_attempt_counters`, `storage_cleanup_queue`, `join_code_attempts`), granting `ALL` strictly to `service_role` and marking `handle_job_terminal_cleanup()` `SECURITY DEFINER`.
- Restrict `public.profiles` `SELECT` strictly to `id = auth.uid()` and revoke `is_username_available` / `is_display_name_available` from `PUBLIC, anon, authenticated` (`20261218000001`).
- Set `upsert: false` on `print-job-vault` browser uploads (`supabaseClient.ts`) so uploads stay strictly `INSERT`-only without requiring `SELECT`/`UPDATE` storage policies.

### D. Cloudflare Workers (Static Assets) Deployment
- Add root `wrangler.jsonc` (`name = "printit"`, `assets.directory = "./apps/web/dist"`, `not_found_handling = "single-page-application"`) and `apps/web/public/_headers` (CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`).
- Do **not** include `apps/web/public/_redirects` with `/* /index.html 200`, as Cloudflare Workers Static Assets rejects it as an infinite loop (`code: 100324`) and already serves SPA fallbacks via `not_found_handling`.
