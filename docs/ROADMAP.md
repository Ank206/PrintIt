# PrintIt Post-v1 Feature Roadmap

*Last updated: 2026-12-19*

This document tracks planned post-v1 improvements intentionally deferred from the initial v1 release.

---

## 1. Smart Polling & Hybrid Status Reconciliation

- **Current v1 State:** Foreground job status transitions (`pending -> claimed -> printing -> printed / failed`) and hardware events (`printer_events`) are delivered via authenticated, user-scoped Supabase Realtime WebSockets ([realtime.ts](file:///home/anush-kapoor/Documents/PrintIt/apps/web/src/services/realtime.ts)).
- **Planned Enhancement:** Replace or back up Realtime WebSockets in `App.tsx` with **Smart Polling**:
  - **Adaptive cadence:** Fast polling (~3s) only while the user has non-terminal jobs (`pending`, `claimed`, `printing`) or `JoinPrinterModal` is open; slow polling (~20–30s) when idle and visible.
  - **Visibility & lifecycle awareness:** Pause polling automatically when `document.hidden === true`; run an immediate reconciliation fetch on `visibilitychange`, `window.focus`, job submission, and job cancellation.
  - **Transition diffing:** Detect status transitions across polled snapshots so in-app toasts and printer online/approval states stay accurate even after mobile browser sleep or WebSocket drops.
  - **Why deferred:** Hardened, user-filtered Realtime WebSockets satisfy v1 foreground needs with lower REST request volume; Smart Polling will eliminate mobile WebSocket drop edge cases in v1.1+.

---

## 2. Background Push Notifications

- **Current v1 State:** Background Web Push (`send-web-push` Edge Function, `push_subscriptions` table, and `sw.js`) was removed in [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md) to keep v1 operationally lean.
- **Planned Enhancement:** Re-introduce privacy-preserving lock-screen notifications when a user backgrounds or closes the PWA:
  - **Web Push (RFC 8030 / RFC 8292):** Store user-scoped VAPID push subscriptions in `push_subscriptions` (`user_id = auth.uid()`), decrypt/send encrypted push payloads via a dedicated Edge Function triggered on `print_jobs` and `printer_events` changes.
  - **Privacy Hygiene:** Never include filenames, display names, or document metadata in push payloads — only generic status strings (*"Your print job is complete"*, *"Printer requires attention"*).
  - **Owner & Affected-User Routing:** Route job-level updates strictly to `print_jobs.user_id`; route hardware alerts (`paper_jam`, `out_of_paper`, `door_open`, `offline`) to the printer owner and users with active jobs on that printer.

---

## 3. Custom SMTP & Deliverability Hardening

- **Current v1 State:** Uses Supabase Auth's built-in email service with Email + Password as primary login (and Magic Link fallback).
- **Planned Enhancement:** Configure a dedicated SMTP provider (e.g., Resend or Brevo) in Supabase Auth with SPF/DKIM/DMARC records on a custom domain to remove Supabase's default rate caps and improve inbox placement for confirmation and password-reset emails.

---

## 4. Slow-Network Signed-URL Refresh & Owner Printer Management UI

- **Signed-URL Refresh / Extended TTL:** Increase `SIGNED_URL_TTL_SECONDS` in `daemon-job-blobs` (from 60s to 180–300s) and/or add automatic re-signing on HTTP `400`/`403` in `worker.py` for large multi-file jobs over slow connections.
- **Owner Printer Deletion & Cleanup UI:** Expose a "Remove Printer" action in `JoinPrinterModal.tsx` backed by the existing `"Owners can delete own printers"` RLS `DELETE` policy (useful when a printer laptop is re-paired to another account or retired).
