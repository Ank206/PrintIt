# Decision Record 0004: Notifications & Error Scope

- **Status:** PARTIALLY SUPERSEDED by [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md) (Web Push & Edge Function removed; In-App Realtime remains active)
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner

---

## Context
Users and printer owners need immediate feedback when:
1. A job changes state (claimed, printing, printed, failed).
2. A hardware issue occurs (paper jam, out of paper, printer offline).

Notifications must work both when the app is actively open and when the user is backgrounded or has their phone locked.

---

## Decision

### 1. Error Scope & Target Audience
- **Job-level errors** (integrity mismatch, unsupported schema, decode error): Notify **only the user** who submitted the job.
- **Printer-level errors** (paper jam, empty tray, disconnected/offline daemon): Notify **both the printer owner** (who can fix physical hardware) and **affected users** with queued/delayed jobs.

### 2. Delivery Architecture
- **In-App Realtime (Active Users):** Supabase Realtime channels deliver instantaneous status updates, error banners, and progress indicators within the UI.
- **Web Push API (Background / Closed App):** 
  - An Edge Function triggers standard Web Push (VAPID) to registered push subscriptions.
  - Handled by a background Service Worker on Android and iOS (installed PWA).
- **Privacy Hygiene:** Push notification payloads never include filenames, user names, or sensitive content. They use generic phrasing: *"Your print is ready"*, *"Printer needs attention"*.
