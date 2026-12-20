# PrintIt v1: Agent Brief

*Official Project Name:* **PrintIt** (formerly "CloudPrint")  
*Last updated:* 2026-12-19  
*Reference Architecture:* [AI_CONTEXT.md](file:///home/anush-kapoor/Documents/PrintIt/AI_CONTEXT.md) and [docs/architecture/](file:///home/anush-kapoor/Documents/PrintIt/docs/architecture/)

You are the lead engineer on this project. Build v1 of a web-based remote printing system: the **frontend (web app)**, the **backend**, and the **printer daemon**. Read this brief and all linked architecture docs before doing anything.

---

## 0. How we work together (Core Rules)

1. **Never assume. Ask.** If anything is unclear, ask before proceeding. Ask one topic at a time.
2. **For every non-trivial decision** (tech stack, libraries, data model, folder structure, crypto scheme, pairing flow, etc.):
   - List ALL realistic approaches.
   - Give pros and cons of each, judged against this project's goals: simplicity, low cost, security, reliability on cheap USB printers, and maintainability by AI agents.
   - Give your recommendation and why, then STOP and wait for decision.
3. **Record every decision** in numbered Design Decision Records in `docs/decisions/` at the moment it is made.
4. **Explain things simply.** Plain language, short messages, deeper detail on request.
5. **Work in small, reviewable steps.** After each milestone, summarise what you did and wait for go-ahead.
6. **Be honest about security limits.** Never claim the system protects against more than it does. Use well-known cryptographic primitives (libsodium).

---

## 1. Goal and actors

Users upload photos (and later documents) from their phone or laptop and choose a print layout. A "printer machine" (a Linux laptop with a USB printer—tested with an Epson L380 using CUPS) picks up the jobs and prints them. Users see live status. Files are end-to-end encrypted so the database and cloud storage never hold readable files.

Actors:
- **User**: signs in, joins printers, uploads and prints.
- **Printer owner**: a user who has paired a printer daemon to their account. Manages that printer's members and join code.
- **Printer daemon**: NOT a human account. A background Python program on the printer laptop with its own device identity (`role: 'printer'`) and a private key that never leaves the laptop.

---

## 2. Agreed Architectural Decisions

All foundational decisions have been finalized and documented in [docs/decisions/](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/):

- **Tech Stack & Hosting ([DDR 0001](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0001-backend-and-database.md), [DDR 0021](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0021-v1-auth-realtime-and-static-hosting.md)):**
  - Frontend: React + Vite (PWA) deployed on Cloudflare Workers (Static Assets) / Cloudflare Pages.
  - Backend/Database: Supabase (PostgreSQL with strict RLS, isolated `printer_secrets`, `SECURITY DEFINER` RPCs, Supabase Auth with Email + Password & Magic Link fallback, private `print-job-vault` Storage, Realtime, `pg_cron`) + 5 focused Deno Edge Functions (`confirm-pairing`, `join-printer`, `rotate-join-code`, `daemon-job-blobs`, `cancel-print-job`) per [DDR 0020](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0020-rls-hardening-edge-functions-and-80bit-fingerprints.md).
- **Daemon Language & Host ([DDR 0002](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0002-daemon-language.md)):**
  - Python 3.11+ running as a background worker (`python -m printit_daemon.worker`) / `systemd` service.
  - Image composition with `Pillow` and PDF handling with `reportlab`.
  - Local atomic SQLite journal in WAL mode (`0600` permissions).
  - Outbound-only polling (`rpc_claim_next_job`) + signed-URL blob downloads (`daemon-job-blobs`); Smart Polling for web UI tracked in [docs/ROADMAP.md](file:///home/anush-kapoor/Documents/PrintIt/docs/ROADMAP.md).
  - Test printer: Epson L380 (USB, CUPS).
- **Cryptography & E2EE ([DDR 0003](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0003-crypto-scheme.md), [DDR 0020](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0020-rls-hardening-edge-functions-and-80bit-fingerprints.md)):**
  - Libraries: `libsodium-wrappers` (browser WASM) and `PyNaCl` (Python daemon).
  - Symmetric Cipher: `crypto_aead_xchacha20poly1305_ietf` for files and manifest with Additional Authenticated Data (AAD binding `jobId`, `printerId`, `fileIndex`).
  - Key Wrapping: X25519 sealed box (`crypto_box_seal`).
  - Join Code Fingerprint: 16 characters (80-bit BLAKE2b `RawEncoder` in Crockford base32, `XXXX-XXXX-XXXX-XXXX`) inside a 28-char join code, verified and pinned per browser device (`keyPinning.ts`).
  - File Size Cap: 25 MB per file (100 MB total).
  - Cross-language CI test vectors (bidirectional test: JS <-> Python).
- **Notifications & Error Scope ([DDR 0004](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0004-notifications.md), [DDR 0021](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0021-v1-auth-realtime-and-static-hosting.md)):**
  - In-app live status toasts/banners via user-scoped Supabase Realtime (Web Push removed in [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md); Smart Polling & Web Push tracked in [docs/ROADMAP.md](file:///home/anush-kapoor/Documents/PrintIt/docs/ROADMAP.md)).
  - Generic privacy-preserving notification payloads (*"Your document is printed and ready for pickup!"*).
  - Printer-level errors (jam, out of paper) notify both owner and active members.
- **Execution Timing ([DDR 0005](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0005-encryption-timing.md)):**
  - Unified Milestone 4: Encryption is built directly into the job pipeline from day one; no temporary plaintext pipelines.
- **Daemon Pairing Flow ([DDR 0006](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0006-daemon-pairing-flow.md), [DDR 0020](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0020-rls-hardening-edge-functions-and-80bit-fingerprints.md)):**
  - Hardened RFC 8628 Device Flow with two codes: secret 256-bit `device_code` (held only by CLI) + 8-char `user_code` (Crockford base32 typed on web), finalized by `confirm-pairing` Edge Function.
  - Full 16-character (80-bit) fingerprint match.
  - Interactive operator reverse-confirmation in the terminal (`Accept pairing with this account? [y/N]`).
- **Access Control & Membership ([DDR 0007](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0007-printer-membership-flow.md), [DDR 0020](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0020-rls-hardening-edge-functions-and-80bit-fingerprints.md)):**
  - Hybrid 28-char Join Code (peppered HMAC-SHA256 in `join-printer`) + Owner Approval Queue (`pending_approval` -> `active`).
  - Owner can approve, reject, or remove members at any time (immediately cancelling pending/claimed jobs).
  - Join code rotation via `python -m printit_daemon.setup --rotate-code`.
  - Protection via user/IP rate-limiting tables (`join_code_attempts`, `security_attempt_counters`).
- **Name Stamp Placement ([DDR 0008](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0008-name-stamp-placement.md)):**
  - Neat single-line footer rendered in the bottom margin outside photo slots.
  - Opt-in toggle per job; preview shows what will be printed.
- **Data Retention & Expiry TTL ([DDR 0009](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0009-data-retention-ttl.md)):**
  - Immediate file purge from storage on terminal state (`printed` or `cancelled`).
  - 72-hour TTL for unprinted jobs via `pg_cron`.
  - 30-day retention in local daemon SQLite journal for deduplication and restart recovery.
- **Layouts & UI:**
  - Layouts in v1: 1-on-1, 2-on-1, 3-on-1, and 4-on-1 on A4.
  - Copies supported (capped at 5).
  - Layout selector positioned as a **horizontal bar** at the bottom directly above the Print button.

---

## 3. End-user journey

1. User visits the site for the first time.
2. Brief intro screen explains how to use the app (shown once, skippable).
3. Sign in with Email + Password (primary, mandatory email confirmation) or Magic Link fallback.
4. **Onboarding profile:** unique username, unique display name, optional phone number (labeled self-entered).
5. **Add a printer:** user enters 28-char join code. `join-printer` Edge Function validates HMAC-SHA256 hash against `printer_secrets`; client verifies 16-char fingerprint and pins public key per device (`keyPinning.ts`). Membership created in `pending_approval` until owner approves.
6. **Print tab:**
   - **Photos:** 1-on-1, 2-on-1, 3-on-1, 4-on-1 (A4); colour/B&W; print quality; interactive preview (crop, zoom, reposition). Horizontal layout selector bar above Print button.
   - **Documents:** PDF; colour/B&W; print quality; static preview.
   - Name stamp opt-in toggle (margin footer).
   - Target printer selector.
7. User taps Print. Job status becomes **pending**.
8. Browser verifies per-device pinned printer key, generates random 32-byte key, encrypts files & manifest with XChaCha20-Poly1305 (AAD bound), wraps key with X25519 sealed box, uploads (`upsert: false`) to `print-job-vault`, and calls `rpc_submit_print_job`.
9. Daemon claims job atomically, fetches 60s signed URLs via `daemon-job-blobs`, decrypts in RAM (`/dev/shm`), validates hashes, prints via CUPS `lp`, updates status to `printed`, and purges encrypted blobs.

---

## 4. Execution Plan & Current Status

- **Phase 0: Discovery** — [COMPLETED]
- **Phase 1: Tech Stack Decisions** — [COMPLETED]
- **Phase 2: Design (Docs before code)** — [COMPLETED] (Architecture docs 01–05 + Decisions 0001–0009)
- **Phase 3: Build in Milestones** — [IN PROGRESS]
  - **Milestone 1 (Skeleton):** Monorepo structure, shared package (types, schemas, layout geometry), test setup. *(Current)*
  - **Milestone 2 (Auth & Profile):** Sign-in, email verification, onboarding profile with unique constraints, Turnstile bot check, initial RLS rules.
  - **Milestone 3 (Printers & Membership):** Pairing flow (RFC 8628), join code Argon2id hashing, fingerprint verification, approval queue, member management, `daemon --setup`.
  - **Milestone 4 (Unified Job Pipeline & Encryption Engine):** Encrypted manifest schema, client libsodium encryptor, storage upload, server atomic claim & lease RPC, daemon claim worker, `/dev/shm` RAM decryption & hash validation, Pillow/ReportLab layout composition, margin footer stamp, CUPS printing (`lp`), SQLite WAL journal, crash recovery, and immediate storage purge.
  - **Milestone 5 (Print UI & Preview):** Responsive React PWA, horizontal bottom layout selector, interactive canvas preview (drag, reposition, crop, zoom), documents tab (PDF), job list with cancel button.
  - **Milestone 6 (Live Status & Notifications):** Realtime WebSocket updates, in-app toast notifications, error taxonomy (job vs printer level), owner jam alerts (Web Push / Edge Function later removed in [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md)).
  - **Milestone 7 (Hardening & Security Verification):** COMPLETED — Rate limits, 72h TTL cron, `printer_secrets` isolation, 5 Edge Functions, 80-bit fingerprints, per-device key pinning, strict `profiles`/`storage.objects` RLS, automated test verification of all 23 threat cases.
  - **Milestone 8 (Real-Printer Testing):** IN PROGRESS — Live deployment on Cloudflare Workers Static Assets (`printit.printit-app.workers.dev`) and hardware QA on Epson L380.
