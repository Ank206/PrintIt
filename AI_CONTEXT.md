# AI_CONTEXT.md: PrintIt Project Overview

*Last updated: 2026-12-19*

## 1. What is PrintIt?
PrintIt is an **end-to-end encrypted remote printing system**. 
Users can upload photos and documents from their mobile devices or laptops, choose custom layouts (1-on-1, 2-on-1, 3-on-1, 4-on-1 on A4), preview them interactively, and send jobs to a remote physical printer. A background Python daemon running on a Linux machine attached to a USB printer (tested with Epson L380 via CUPS) claims jobs, decrypts files in memory / `/dev/shm`, composes the layout, and spools to CUPS.

At no point does the database or cloud storage ever hold readable plaintext files.

---

## 2. Core Tech Stack
- **Frontend:** React + Vite (PWA) with Tailwind / Vanilla CSS styling, deployed on Cloudflare Workers (Static Assets) / Cloudflare Pages.
- **Backend & Database:** Supabase (PostgreSQL with Row Level Security, `SECURITY DEFINER` RPCs, Supabase Auth, private `print-job-vault` Storage, Realtime) + 5 focused Deno Edge Functions (`confirm-pairing`, `join-printer`, `rotate-join-code`, `daemon-job-blobs`, `cancel-print-job`) for external peppering and signed-URL blob brokering per [DDR 0020](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0020-rls-hardening-edge-functions-and-80bit-fingerprints.md).
- **Scheduled Tasks:** `pg_cron` inside PostgreSQL (heartbeat tracking, lease expiry, storage cleanup).
- **Bot Mitigation & Rate Limiting:** Cloudflare Turnstile + PostgreSQL / Edge Function attempt counters (`security_attempt_counters`, `join_code_attempts`).
- **Printer Daemon:** Python 3.11+ running as a `systemd` service using CUPS (`lp`, `lpstat`), `Pillow` (image composition), `reportlab`, and `sqlite3` WAL journal.
- **Cryptography:** `libsodium-wrappers` (browser WASM) and `PyNaCl` (Python daemon).
  - Cipher: `crypto_aead_xchacha20poly1305_ietf` with Additional Authenticated Data (`jobId`, `printerId`, file index).
  - Key Wrapping: X25519 sealed box (`crypto_box_seal`).
  - Join Code: 12 random characters (60 bits) + 16-character BLAKE2b (`RawEncoder`, 80 bits) public key fingerprint = 28 chars (`XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`).

---

## 3. Repository Layout & Architecture Documentation
```
PrintIt/
├── AI_CONTEXT.md               # You are here: single-page project orientation
├── AGENTS.md                   # Pointer for AI coding assistants
├── cloudprint-v1-agent-brief.md# Original product brief and requirements
├── docs/
│   ├── ROADMAP.md                # Planned post-v1 features (Smart Polling, Push, SMTP)
│   ├── architecture/
│   │   ├── 01-system-overview.md
│   │   ├── 02-data-model.md
│   │   ├── 03-job-lifecycle-and-state-machine.md
│   │   ├── 04-security-and-crypto-design.md
│   │   └── 05-threat-model.md
│   └── decisions/              # Numbered Design Decision Records (DDRs)
│       ├── 0001-backend-and-database.md
│       ├── 0002-daemon-language.md
│       ├── 0003-crypto-scheme.md
│       ├── 0004-notifications.md
│       ├── 0005-encryption-timing.md
│       ├── 0006-daemon-pairing-flow.md
│       ├── 0007-printer-membership-flow.md
│       ├── 0008-name-stamp-placement.md
│       ├── 0009-data-retention-ttl.md
│       ├── 0010-realtime-and-push-notification-pipeline.md
│       ├── 0019-remove-deno-edge-functions-and-web-push.md
│       ├── 0020-rls-hardening-edge-functions-and-80bit-fingerprints.md
│       └── 0021-v1-auth-realtime-and-static-hosting.md
├── packages/
│   └── shared/                 # Shared types, manifest schemas, layout geometry
├── apps/
│   ├── web/                    # React + Vite PWA (Cloudflare Workers / Pages)
│   └── daemon/                 # Python 3.11+ printer service
├── wrangler.jsonc              # Cloudflare Workers Static Assets config
└── supabase/                   # Migrations, Edge Functions, RLS, PostgreSQL RPCs
```

---

## 4. Current Status & Phase
- **Phase 0 (Discovery):** COMPLETED.
- **Phase 1 (Tech Stack):** COMPLETED (Decisions 0001 through 0009 recorded).
- **Phase 2 (Design - Docs before code):** COMPLETED (Architecture docs 01 through 05 recorded).
- **Phase 3, Milestone 1 (Skeleton):** COMPLETED (@printit/shared package built & tested, daemon scaffolding, CI).
- **Phase 3, Milestone 2 (Auth & Profile):** COMPLETED (SQL migration, triggers, RLS, Zod schemas, tests).
- **Phase 3, Milestone 3 (Printers & Membership):** COMPLETED (RFC 8628 pairing flow, join code engine, approval queue SQL, daemon setup CLI, tests).
- **Phase 3, Milestone 4 (Job Pipeline & Encryption Engine):** COMPLETED (Hardened RPCs with caller authentication, libsodium E2EE, RAM composition, CUPS spooler, SQLite WAL journal, cross-language tests).
- **Phase 3, Milestone 5 (Print UI & Interactive Preview):** COMPLETED (React + Vite PWA, horizontal bottom layout selector, true A4 preview, PDF tab, queue/cancel modal).
- **Phase 3, Milestone 6 (Live Status & Notifications & UI QA Refinements):** COMPLETED (Supabase Realtime WebSockets, in-app toast card system, hardware error routing, Final Preview confirmation review screen with state preservation, long-press photo slot toolbar with border/center fit & 90° rotation, non-editable visual PDF document preview, mobile modal dynamic viewport scroll locking, Decision 0010 recorded; background Web Push & `send-web-push` Edge Function later removed in [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md)).
- **Phase 3, Milestone 7 (Hardening & Security Verification):** COMPLETED (pg_cron lease/TTL reconciliation, heartbeat offline detection, storage purge queue, join code rate limiting, `printer_secrets` isolation, 5 Edge Functions, 80-bit fingerprints, per-device key pinning, strict `profiles`/`storage.objects` RLS, Decisions 0014, 0020 & 0021 recorded).
- **Phase 3, Milestone 8 (Real-Printer Testing & Live Hosting):** IN PROGRESS (Web app live on Cloudflare Workers Static Assets; physical Epson L380 QA & E2E verification underway).

---

## 5. Working Rules for AI Agents
1. **Never assume; ask.** If an edge case or requirement is unclear, ask before proceeding.
2. **Docs first, code second.** Update documentation and decision records in the same change as the code.
3. **No secrets in client or daemon.** Neither the web client nor the daemon ever receives the Supabase `service_role` key or `JOIN_CODE_PEPPER`.
4. **Daemon staging & host boundary:** Daemon code must decrypt only into memory / `/dev/shm` and unlink temp files in `finally:`; note that CUPS (`/var/spool/cups/`) and swappable memory depend on Linux host hardening (`PreserveJobFiles No`, encrypted swap / `swapoff`).
5. **v1 Realtime & Future Roadmap:** v1 uses authenticated, user-scoped Realtime WebSockets in the web app (`realtime.ts`); Smart Polling and background Push Notifications are tracked for post-v1 in [docs/ROADMAP.md](file:///home/anush-kapoor/Documents/PrintIt/docs/ROADMAP.md).
