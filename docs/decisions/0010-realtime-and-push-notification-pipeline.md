# Decision Record 0010: Realtime & Web Push Notification Pipeline

- **Status:** PARTIALLY SUPERSEDED by [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md) (Section 1 In-App Realtime remains active; Section 2 Web Push / `send-web-push` removed)
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner
- **Related Records:** [0004-notifications.md](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0004-notifications.md)

---

## Context
Milestone 6 requires delivering real-time status transitions and background lock-screen notifications for print jobs and hardware state.
Users need immediate in-app visual feedback when their job is claimed, printing, printed, or failed.
When users lock their mobile devices or background the PWA, standard WebSocket connections are terminated by the mobile operating system. A reliable background push delivery mechanism via the Web Push API (RFC 8030 / RFC 8292) is therefore mandatory.

---

## Decision

### 1. In-App Realtime Transport (Active Session)
- **Supabase Realtime Postgres Changes:** Publication `supabase_realtime` is enabled for `print_jobs` and `printer_events`.
- **Client Channel Filter:** Client subscribes with filter `user_id=eq.${auth.uid()}` on `print_jobs` and `printer_id=eq.${activePrinterId}` on `printer_events`.
- **In-App Toast System:** Direct status transitions (`pending -> claimed -> printing -> printed / failed`) trigger animated UI toast cards with progress bars and quick navigation to the Job History drawer.

### 2. Background Push Transport (Background / Locked Device)
- **Service Worker (`public/sw.js`):** Standard W3C Service Worker installed during PWA initialization. Handles `push` events and `notificationclick` events to focus or navigate to the active job.
- **Subscription Storage:** A dedicated `push_subscriptions` table in Supabase stores client VAPID endpoints, `p256dh` public keys, and `auth` secrets, strictly secured with Row-Level Security (`user_id = auth.uid()`).
- **Edge Function (`send-web-push`):**
  - Triggered by database webhook on `print_jobs` and `printer_events` state changes.
  - Generates standard RFC 8292 VAPID headers and encrypted payloads.
  - Prunes expired or invalid subscriptions (`410 Gone` / `404 Not Found`) automatically.

### 3. Error Routing Matrix & Privacy Hygiene
- **Job-level transitions** (`claimed`, `printing`, `printed`, `failed`): Routed strictly to the job submitter (`user_id`).
- **Printer-level hardware alerts** (`paper_jam`, `out_of_paper`, `door_open`, `offline`): Routed to:
  1. The printer owner (so physical hardware can be addressed immediately).
  2. All users with active (`pending` or `printing`) jobs on that printer (so they know why their output is held).
- **Privacy Hygiene:** No file names, personal details, or sensitive metadata in push payloads. Payloads use generic phrasing: *"Your print job is printing"*, *"Document ready for pickup"*, *"Printer attention required"*.

---

## Verification
- Postgres migration `20261010000004_create_notifications_and_realtime.sql` compiles and defines tables, RLS, and publication.
- Web client service worker and push manager compile cleanly.
- Unit tests verify push subscription schemas and notification routing rules.
