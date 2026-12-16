# Decision Record 0001: Backend, Database & Hosting Platform

- **Status:** AGREED
- **Date:** 2026-10-09
- **Decided by:** Lead Engineer & Project Owner

---

## Context
PrintIt requires:
1. User authentication (Email/Password, Google OAuth).
2. A database to store printer profiles, memberships, job queue states, and unique user/display names.
3. Outbound-only real-time job notifications for the Linux printer daemon.
4. Scheduled background checks (offline printer heartbeats, expired leases).
5. Secure storage for end-to-end encrypted print blobs.
6. Low operating cost ($0 free tier) and simple operations without complex infrastructure management.

Initially, Firebase (Auth, Firestore, Cloud Functions, Cloud Storage) was considered. However, Firebase Cloud Functions requires activating the Blaze (pay-as-you-go) billing plan with a credit card, and NoSQL Firestore makes atomic job leasing and case-insensitive unique display names more complex. Additionally, hosting a backend on Vercel presents limitations with cron frequency on free tiers (limited to once per day).

---

## Options Considered

### Option 1: Firebase Ecosystem
- **Pros:** Backed by Google; never pauses on inactivity; integrated auth.
- **Cons:** Requires a credit card to enable Cloud Functions; NoSQL makes relational constraints (atomic leases, unique display names, joins) prone to race conditions and complex transactions.

### Option 2: Supabase (PostgreSQL + Auth + Storage + Realtime) + Cloudflare Pages (Selected)
- **Pros:**
  - 100% free tier without mandatory credit card registration.
  - Relational Postgres simplifies atomic operations (`UPDATE ... WHERE status = 'pending' RETURNING *`) and case-insensitive unique constraints (`UNIQUE(LOWER(display_name))`).
  - Built-in `pg_cron` allows automated heartbeat/offline checks directly in SQL every minute.
  - Supabase Realtime provides instant WebSocket updates to the daemon without open ports or polling.
  - Frontend hosted on Cloudflare Pages (free, fast edge CDN, unlimited bandwidth).
- **Cons:**
  - Free tier databases pause after 7 days of total inactivity (mitigated by automated keep-alive ping or active printer heartbeats).

---

## Decision
We chose **Option 2: Supabase Ecosystem** (PostgreSQL, Supabase Auth, Storage, and Realtime) paired with a **React + Vite PWA on Cloudflare Pages**.

---

## Consequences
- We will use PostgreSQL schemas with Row Level Security (RLS) policies.
- Database functions (`SECURITY DEFINER` RPCs) and `pg_cron` handle server-authoritative actions (pairing, join code hashing, job claiming). *(Note: Deno Edge Functions were later removed per [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md)).*
- We will set up a lightweight scheduled keep-alive ping to ensure the Supabase free instance stays active during periods without test prints.
