# PrintIt: End-to-End Encrypted Remote Printing System

[![PrintIt CI](https://github.com/Ank206/PrintIt/actions/workflows/ci.yml/badge.svg)](https://github.com/Ank206/PrintIt/actions/workflows/ci.yml)
[![Node Version](https://img.shields.io/badge/node-22.x-green.svg)](https://nodejs.org/)
[![Python Version](https://img.shields.io/badge/python-3.11%20%7C%203.12%20%7C%203.13-blue.svg)](https://www.python.org/)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

> **PrintIt** is a zero-knowledge, end-to-end encrypted (E2EE) remote printing system. Users can upload photos from their mobile phones, tablets, or laptops, customize A4 print layouts with interactive gesture controls (drag, pinch-to-zoom, rotate, fit-to-center/border), and send jobs to a physical printer connected to a remote Linux machine. *(Note: The **v1 release supports photo/image printing only** — end-to-end PDF document printing is not supported in v1.)*
>
> **Core Security Guarantee:** Cloud infrastructure (Supabase PostgreSQL database and private `print-job-vault` storage bucket) **never holds readable plaintext files or decryption keys**. Files are encrypted client-side in the browser WebAssembly runtime, decrypted on the paired Linux printer host inside `/dev/shm` before CUPS spooling, and immediately purged from cloud storage. See [Security Boundaries & Known Limitations](#security-boundaries--known-limitations) for host-level CUPS spool and swap considerations.

---

## Table of Contents

1. [Executive Summary & Key Features](#1-executive-summary--key-features)
2. [System Architecture & Data Flow](#2-system-architecture--data-flow)
   - [High-Level Component Topology](#high-level-component-topology)
   - [End-to-End Job Lifecycle & Cryptographic Sequence](#end-to-end-job-lifecycle--cryptographic-sequence)
   - [Cryptographic Primitives & Key Management](#cryptographic-primitives--key-management)
   - [Security Boundaries & Known Limitations](#security-boundaries--known-limitations)
   - [RAM-Only Staging & Host Hardening](#ram-only-staging--host-hardening)
3. [Codebase Navigation & Directory Map](#3-codebase-navigation--directory-map)
4. [Design Decision Records (DDRs) Quick Reference](#4-design-decision-records-ddrs-quick-reference)
5. [Local Development & Setup Guide](#5-local-development--setup-guide)
6. [Cloudflare Deployment Guide](#6-cloudflare-deployment-guide)
7. [Testing & Quality Assurance](#7-testing--quality-assurance)

---

## 1. Executive Summary & Key Features

* **Zero-Knowledge Cloud Infrastructure:** Raw documents and images are encrypted in the client browser with `XChaCha20-Poly1305` using an ephemeral 32-byte Job Key before uploading to Supabase Storage. The symmetric Job Key is wrapped using `X25519` sealed box public-key cryptography (`crypto_box_seal`).
* **80-Bit Fingerprints & Per-Device Key Pinning:** Every printer X25519 public key generates a 16-character (80-bit) BLAKE2b `RawEncoder` fingerprint (`XXXX-XXXX-XXXX-XXXX`). Browsers verify and pin the printer's public key per user and device in `localStorage` ([keyPinning.ts](apps/web/src/utils/keyPinning.ts)) before encrypting any job.
* **Interactive WYSIWYG A4 Canvas:** Real-time preview with 1-on-1, 2-on-1, 3-on-1, and 4-on-1 photo grid layouts. Touch gestures allow smooth pan, pinch-to-zoom, 90° rotation, and aspect ratio fitting (`cover` vs `contain`).
* **300 DPI Client-Side Slot Baking:** Images are rasterized to exact 300 DPI target millimeter dimensions on an off-screen HTML5 `<canvas>` before encryption ([imageBaker.ts](apps/web/src/utils/imageBaker.ts)).
* **v1 Scope — Images Only (No PDF Printing Yet):** The web UI includes a client-side PDF preview (`pdfjs-dist` inline worker), **but end-to-end PDF printing is not supported in v1**. The v1 Linux daemon only decodes and composes raster image jobs via Pillow (`1-on-1` to `4-on-1` A4 layouts); submitting a `.pdf` document will fail during daemon composition until post-v1 native PDF spooling is added.
* **Email + Password Auth & Magic Link Fallback:** Mandatory email confirmation on sign-up, password reset recovery (`PASSWORD_RECOVERY`), and passwordless Magic Link fallback ([LoginScreen.tsx](apps/web/src/components/LoginScreen.tsx)).
* **Hardened RFC 8628 Pairing Flow:** Dual-code pairing (256-bit secret `device_code` held by CLI, 8-char `user_code` entered on web, 16-char fingerprint verification, and interactive terminal reverse confirmation) finalized via the `confirm-pairing` Edge Function.
* **Peppered 28-Char Join Codes & Approval Queue:** 28-character Crockford Base32 join codes (`12 random secret chars + 16 fingerprint chars`), hashed with external `HMAC-SHA256(JOIN_CODE_PEPPER, secret_12)` inside Deno Edge Functions, protected by user/IP rate limits and an owner approval queue (`pending_approval` → `active`).
* **Private Blob Vault & Signed-URL Broker:** `print-job-vault` is completely private (`authenticated` users only have `INSERT` under `jobs/<auth.uid()>/...`). The daemon fetches ciphertexts via 60-second signed URLs minted by `daemon-job-blobs` after constant-time `daemon_token` verification.
* **Reliable Spooling & Resilient Journaling:** Python 3.11+ daemon with atomic `FOR UPDATE SKIP LOCKED` leasing (`5-minute` leases), local SQLite WAL journal (`0600`), CUPS spooling (`lp`, `lpstat`), hardware event reporting, and user-scoped Supabase Realtime WebSocket toasts.

### Security Boundaries & Known Limitations

PrintIt's zero-knowledge guarantee applies strictly to **cloud infrastructure and network transport** (Supabase DB, Storage, and Edge Functions never see plaintext documents, filenames, or job keys). On the **local printer host**, the following OS and CUPS behaviors apply unless you harden the host:

1. **CUPS Spool Disk Retention (`/var/spool/cups`):** The daemon decrypts into `/dev/shm` and unlinks its temporary PDF immediately in `finally:`, **but** submitting the job via `lp` hands a copy to `cupsd` under `/var/spool/cups/`. Modern CUPS defaults to `PreserveJobFiles 86400` (**retaining spooled documents on disk for 24 hours**), and even with `PreserveJobFiles No`, CUPS writes the queued file to `/var/spool/cups/` until printing completes unless that directory is mounted on `tmpfs`/`ramfs`.
2. **Linux Swap & `tmpfs` Swappability:** `/dev/shm` (`tmpfs`) and Python heap buffers (`bytes`, `io.BytesIO`, Pillow `Image`) can be paged out to disk swap by the Linux kernel under memory pressure unless swap is disabled (`swapoff`) or encrypted (LUKS).
3. **Trusted Printer Host & Output Tray:** PrintIt does not protect against a compromised/root attacker on the physical printer laptop or someone picking sheets up from the physical tray.
4. **Operational Metadata & Web Host Trust:** Cloud DB rows still store non-content metadata (`printer_id`, `user_id`, `owner_snapshot_name`, optional `owner_snapshot_phone`, ciphertext sizes, timestamps). Browser encryption depends on trusted static bundle delivery (Cloudflare + `_headers` CSP) and `localStorage` for per-device key pinning (`keyPinning.ts`).
5. **v1 Feature Limitation (No PDF Printing):** Only photo/image jobs print end-to-end in v1; PDF uploads are not yet supported by the daemon's Pillow-based composer.

> **Heads-up (Single Board Computers / Low-Memory Hardware):** PrintIt has **not** yet been tested on a Single Board Computer (SBC) or benchmarked for peak RAM usage. On low-memory boards, Pillow image composition and vendor CUPS drivers can cause out-of-memory crashes, freezes, or heavy swapping that wears out microSD cards. Check your board's **RAM, CPU architecture, and swap** before deploying — if you test it on an SBC, please share your board specs and results in a GitHub Issue or Discussion!

---

## 2. System Architecture & Data Flow

### High-Level Component Topology

```mermaid
flowchart TB
    subgraph client_tier ["Client Tier (Browser / PWA)"]
        UI["Web App (React 19 + Vite)"]
        CanvasBake["WYSIWYG 300 DPI Canvas Baker"]
        CryptoClient["libsodium WASM Engine + Key Pinning"]
    end

    subgraph edge_host ["Cloudflare & Supabase Edge"]
        CF["Cloudflare Workers (Static Assets) / Pages"]
        Edge["5 Deno Edge Functions<br>(JOIN_CODE_PEPPER, Signed URLs, Purge)"]
    end

    subgraph cloud_infra ["Supabase Backend"]
        Auth["Supabase Auth (Email+Password / Magic Link)"]
        DB[("PostgreSQL 15+<br>(Strict RLS, printer_secrets, pg_cron, RPCs)")]
        Storage[("Private Storage: print-job-vault<br>(Ciphertext Blobs Only)")]
        Realtime["Supabase Realtime (User-Scoped WebSockets)"]
    end

    subgraph printer_machine ["Printer Machine (Linux Laptop / SBC)"]
        Daemon["Python 3.11+ Service"]
        Journal[("SQLite WAL Journal<br>(~/.config/printit/journal.db)")]
        CryptoDaemon["PyNaCl Engine (RAM-only)"]
        RAM[("/dev/shm In-Memory Filesystem")]
        Composer["Pillow / ReportLab Layout Engine"]
        CUPS["CUPS Spooler (lp / lpstat)"]
        Printer["Physical Printer (e.g. Epson L380 USB)"]
    end

    UI --> CF
    UI --> Auth
    UI --> DB
    UI --> Edge
    UI --> Realtime
    UI --> CanvasBake
    CanvasBake --> CryptoClient
    CryptoClient --> Storage

    Edge --> DB
    Edge --> Storage

    Daemon --> DB
    Daemon --> Edge
    Edge -- "60s Signed URLs" --> Storage
    Storage --> RAM
    Daemon --> CryptoDaemon
    CryptoDaemon --> Composer
    Composer --> CUPS
    CUPS --> Printer
    Daemon --> Journal
```

---

### End-to-End Job Lifecycle & Cryptographic Sequence

```mermaid
sequenceDiagram
    autonumber
    actor User as User Mobile / Laptop
    participant Store as Storage (print-job-vault)
    participant DB as Postgres DB (RPCs)
    participant Edge as Edge Functions
    participant Daemon as Linux Python Daemon
    participant CUPS as CUPS Spooler (lp)

    Note over User, Store: 1. Client-Side Key Pinning & Encryption
    User->>User: Verify printer public_key against local pinned fingerprint
    User->>User: Bake photo slots to 300 DPI canvas blobs
    User->>User: Generate random 32-byte Job Key (CSPRNG)
    User->>User: Encrypt blobs with XChaCha20-Poly1305 (AAD = jobId + printerId)
    User->>User: Wrap Job Key with Printer X25519 Public Key (crypto_box_seal)
    User->>Store: Upload ciphertext blobs (upsert: false) to jobs/<uid>/<jobId>/
    User->>DB: rpc_submit_print_job(printer_id, key_version, wrapped_key, paths)

    Note over DB, Daemon: 2. Atomic Claim & Signed Blob Download
    Daemon->>DB: rpc_claim_next_job(p_daemon_token, p_printer_id)
    DB-->>Daemon: Lease granted (status: 'claimed', 5-min lease)
    Daemon->>DB: rpc_update_job_status(job_id, 'printing')
    Daemon->>Edge: POST /daemon-job-blobs (action: 'sign_download')
    Edge-->>Daemon: 60s signed URLs for manifest.enc + file_*.enc
    Daemon->>Store: Download encrypted blobs directly into RAM

    Note over Daemon, CUPS: 3. In-Memory Decryption & Spooling
    Daemon->>Daemon: Unwrap 32-byte Job Key via local X25519 private key
    Daemon->>Daemon: Decrypt manifest & verify AAD and SHA-256 hashes in RAM
    Daemon->>Daemon: Compose A4 page (Pillow / ReportLab) & render footer stamp
    Daemon->>Daemon: Record state 'submitting' in SQLite WAL journal
    Daemon->>CUPS: Spool /dev/shm/printit_<jobId>.pdf via lp
    Daemon->>Daemon: Wipe & unlink /dev/shm temp PDF in finally block

    Note over Daemon, Store: 4. Completion & Storage Purge
    CUPS-->>Daemon: CUPS job completed successfully
    Daemon->>DB: rpc_update_job_status(job_id, 'printed')
    Daemon->>Edge: POST /daemon-job-blobs (action: 'purge')
    Edge->>Store: Immediately delete encrypted blobs
    DB-->>User: User-scoped Realtime toast: 'Print Complete'
```

---

### Cryptographic Primitives & Key Management

| Operation | Primitive / Standard | Implementation | Purpose & Binding |
| :--- | :--- | :--- | :--- |
| **Payload Encryption** | `crypto_aead_xchacha20poly1305_ietf` | `libsodium-wrappers` (WASM) / `PyNaCl` | Symmetric authenticated encryption for files and manifests. |
| **AAD Binding** | Additional Authenticated Data | Bound to `jobId`, `printerId`, `fileIndex` | Prevents ciphertext tampering, replay, and cross-printer injection attacks. |
| **Key Wrapping** | `crypto_box_seal` (X25519) | Ephemeral Curve25519 + Blake2b + XSalsa20 | Wraps the 32-byte Job Key to the printer's static public key. |
| **Key Fingerprint** | BLAKE2b (`RawEncoder`, 10 bytes / 80 bits) | 16-char Crockford Base32 (`XXXX-XXXX-XXXX-XXXX`) | Human-verifiable fingerprint pinned per browser device (`keyPinning.ts`). |
| **Integrity Hashing** | SHA-256 (NIST FIPS 180-4) | Hardware `crypto.subtle` + `pureSha256Hex` | Manifest file integrity verification and daemon/device-code token hashing. |
| **Join Code Verification** | `HMAC-SHA256(JOIN_CODE_PEPPER, secret_12)` | Deno Edge Functions (`confirm-pairing`, `join-printer`, `rotate-join-code`) | Prevents offline brute-forcing on DB leaks; Crockford typo-normalized (`O->0`, `I/L->1`). |

---

### RAM-Only Staging & Host Hardening

1. **Daemon Staging (`/dev/shm`):** The daemon decrypts blobs in Python memory, writes the composed PDF only to `/dev/shm/printit_<jobId>.pdf` (shared-memory `tmpfs`), and unlinks it immediately inside `finally:` once `lp` returns. Note that `tmpfs` and Python heap buffers remain swappable by the OS unless swap is encrypted or disabled, and CUPS maintains its own spool in `/var/spool/cups/`.
2. **Recommended Linux Host Hardening (User-Managed):** PrintIt runs unprivileged, never asks for `sudo`, and never modifies `/etc/cups/cupsd.conf`. During `python3 -m printit_daemon.setup`, the CLI prints an advisory if `PreserveJobFiles` is not `No` and explains the global tradeoff (all print jobs on that laptop—not just PrintIt—will no longer be kept in `/var/spool/cups/` for CUPS re-printing). If you accept that tradeoff, you can manually set `PreserveJobFiles No` in `/etc/cups/cupsd.conf` and restart `cups`, enable full-disk + swap encryption (LUKS) or disable swap, and optionally mount `/var/spool/cups` on `tmpfs`.
3. **Strict `0600` Key Enforcement:** Private keys are written atomically (`os.open(..., 0o600)`) to `~/.config/printit/keys/printer.key` in a `0700` directory, and `worker.py` refuses to start via `load_private_key()` if permissions are loose.
4. **Zero `anon` Exposure & Isolated Secrets:** `anon` has zero table privileges across all `public` tables. `printer_secrets`, `security_attempt_counters`, `storage_cleanup_queue`, and `join_code_attempts` are isolated from both `anon` and `authenticated`. `public.profiles` `SELECT` is restricted to `id = auth.uid()`.
5. **Scoped Daemon Identity:** The daemon authenticates with its `VITE_SUPABASE_PUBLISHABLE_KEY` / `ANON_KEY` plus a per-printer `daemon_token` verified against `printer_secrets.auth_token_hash`. It never holds `service_role`.

---

## 3. Codebase Navigation & Directory Map

```
PrintIt/
├── package.json                    # Monorepo configuration (npm workspaces)
├── wrangler.jsonc                  # Cloudflare Workers Static Assets config
├── AGENTS.md                       # AI agent behavioral rules and guidelines
├── AI_CONTEXT.md                   # Core project summary and technical orientation
├── cloudprint-v1-agent-brief.md    # Product specifications and milestones
├── docs/
│   ├── ROADMAP.md                  # Planned post-v1 features (Smart Polling, Web Push, SMTP)
│   ├── architecture/               # System architecture specifications (01 - 05)
│   └── decisions/                  # Design Decision Records (0001 - 0021)
├── packages/
│   └── shared/                     # @printit/shared: schemas, crypto, 80-bit fingerprints, layout
├── apps/
│   ├── web/                        # React 19 + Vite PWA frontend (+ public/_headers)
│   └── daemon/                     # Python 3.11+ CUPS print daemon
└── supabase/
    ├── full_schema.sql             # Consolidated PostgreSQL schema, RLS & RPCs
    ├── migrations/                 # Incremental SQL migrations (through 20261218000002)
    ├── functions/                  # 5 Deno Edge Functions + _shared/security.ts
    └── tests/                      # SQL test suites (profiles, anon lockdown & RLS)
```

---

## 4. Design Decision Records (DDRs) Quick Reference

The architecture of PrintIt is governed by formal Design Decision Records in [`docs/decisions/`](docs/decisions/):

| DDR | Title | Summary & Decision |
| :--- | :--- | :--- |
| **0001** | Backend & Database | Supabase (PostgreSQL with RLS, `SECURITY DEFINER` RPCs, Storage, Realtime) + Cloudflare static hosting. |
| **0002** | Daemon Language | Python 3.11+ running as `systemd` service, Pillow layout composition, SQLite WAL journal. |
| **0003** | Cryptographic Scheme | `XChaCha20-Poly1305` for files/manifest + `X25519` sealed box + Crockford Base32 fingerprints. |
| **0004** | Notifications | In-app status toasts and hardware alerts (Web Push deferred per DDR 0019 / `docs/ROADMAP.md`). |
| **0005** | Encryption Timing | Unified pipeline: End-to-end encryption active from Milestone 4; no plaintext transition states. |
| **0006** | Daemon Pairing Flow | RFC 8628 Device Flow with secret `device_code`, 8-char `user_code`, and operator terminal reverse confirmation. |
| **0007** | Membership Flow | Hybrid join code + owner approval queue (`pending_approval` -> `active`). |
| **0008** | Name Stamp Placement | Rendered in the page bottom margin outside photo slots; opt-in toggle per job. |
| **0009** | Retention & Expiry TTL | Immediate cloud storage blob purge on terminal state; 72h unprinted TTL via `pg_cron`; 30-day local SQLite journal. |
| **0010** | Realtime & Push Pipeline | Foreground Realtime updates (Web Push / `send-web-push` later removed in DDR 0019). |
| **0011** | Mobile-First UI Scaling | Scaled viewport containment preventing horizontal overflow on small mobile touchscreens. |
| **0012** | Photo Edit Mode | Isolated gesture interactions to prevent canvas touch events from triggering page scroll. |
| **0013** | Gesture Architecture | Pinch-to-zoom, pan offset clamping, and 90° rotation step handling. |
| **0014** | Hardening & Abuse Mitigation | Attempt counters, rate limiting, and stale job lease reconciliation. |
| **0015** | Pairing Bridge & Identity | Scoped daemon authentication token (`auth_token_hash`) removing any need for master credentials on the daemon. |
| **0016** | Worker Dispatch & Ordering | Printers sorted by `last_seen_at DESC`, ensuring jobs target active online daemons. |
| **0017** | LAN Dev Testing & HTTPS | Standalone FIPS 180-4 pure SHA-256 fallback for insecure LAN HTTP testing (`crypto.subtle` unavailable). |
| **0018** | WYSIWYG Canvas Baking | Off-screen 300 DPI HTML5 `<canvas>` baking on the client, eliminating coordinate translation drift in Pillow. |
| **0019** | Remove Web Push Subsystem | Removed `send-web-push`, `push_subscriptions`, and service worker `sw.js`. |
| **0020** | RLS Hardening, Edge Broker & 80-bit Fingerprints | Isolated `printer_secrets`, revoked `anon` bypasses, added 5 focused Deno Edge Functions (`JOIN_CODE_PEPPER` + 60s signed URLs), upgraded to 16-char (80-bit) BLAKE2b fingerprints + 28-char join codes + per-device key pinning, and fixed `42P17` RLS recursion. |
| **0021** | v1 Auth, Realtime & Static Hosting | Email + Password primary auth with mandatory confirmation + Magic Link fallback, user-scoped Realtime WebSockets for v1, `printer_events` / `profiles` / internal table RLS lock-down, and Cloudflare Workers Static Assets / Pages support. |

---

## 5. Local Development & Setup Guide

### Prerequisites

* **Node.js:** v22.x (with `npm` v10+)
* **Python:** v3.11, v3.12, or v3.13
* **CUPS:** Common Unix Printing System (`sudo apt install cups cups-client`)
* **Supabase:** Active Supabase project + Supabase CLI (`npx supabase`)

---

### 1. Monorepo Installation

```bash
git clone https://github.com/Ank206/PrintIt.git
cd PrintIt
npm install
```

---

### 2. Supabase Backend Configuration

1. In the Supabase Dashboard **SQL Editor**, execute [`supabase/full_schema.sql`](supabase/full_schema.sql) for a fresh project (or apply incremental files in `supabase/migrations/` on an existing DB).
2. Run [`supabase/tests/test_anon_lockdown_and_rls.sql`](supabase/tests/test_anon_lockdown_and_rls.sql) in the SQL Editor and verify it finishes with `ALL_RLS_AND_LOCKDOWN_CHECKS_PASSED`.
3. Under **Storage**, create a **private** bucket named `print-job-vault`.
4. Under **Authentication → Providers → Email**, enable **Email** and **Confirm email**, and add your app URLs (`http://localhost:3000` and your deployed HTTPS URL) to **Authentication → URL Configuration → Redirect URLs**.
5. Set Edge Function pepper secret and deploy the 5 Edge Functions:

```bash
npx supabase secrets set JOIN_CODE_PEPPER="<32+ char random secret>"
npx supabase functions deploy confirm-pairing join-printer rotate-join-code daemon-job-blobs cancel-print-job
```

---

### 3. Web Client Configuration & Launch

```bash
cp apps/web/.env.example apps/web/.env
```

Edit `apps/web/.env` (matching [apps/web/.env.example](apps/web/.env.example)):

```ini
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your-publishable-or-anon-key>
```

*(You may also use `VITE_SUPABASE_PUBLISHABLE_KEY` instead of `VITE_SUPABASE_ANON_KEY` — the web client accepts both.)*

Start the Vite dev server (runs on port `3000`):

```bash
npm run dev
```

---

### 4. Linux Printer Daemon Setup

> **Heads-up before running on an SBC:** I haven't tested PrintIt on a Single Board Computer (SBC) yet, or measured its peak RAM use. On low-memory boards, Pillow image processing and vendor CUPS drivers could cause out-of-memory crashes, freezes, or heavy swapping that wears out your SD card. Check your **RAM, CPU architecture, and swap** first — and if you try it on an SBC, please open a GitHub Issue/Discussion with your board specs and results!

```bash
cd apps/daemon
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Edit `apps/daemon/.env` (matching [apps/daemon/.env.example](apps/daemon/.env.example)):

```ini
SUPABASE_URL=https://<your-project-ref>.supabase.co
SUPABASE_ANON_KEY=<your-publishable-or-anon-key>
# Optional (defaults to print-job-vault):
# PRINTIT_STORAGE_BUCKET=print-job-vault
```

Verify CUPS is running (`python3 -m printit_daemon.setup` prints a read-only advisory if `PreserveJobFiles` isn't `No`, without asking for `sudo`, so you can decide whether to edit `/etc/cups/cupsd.conf` yourself):

```bash
lpstat -r   # scheduler is running
lpstat -p   # lists configured printers (e.g. Epson_L380)
```

---

### 5. Pairing Daemon with Web Owner

1. Start pairing from `apps/daemon`:

```bash
python3 -m printit_daemon.setup
```

2. The CLI displays an **8-character pairing code** and a **16-character key fingerprint** (`XXXX-XXXX-XXXX-XXXX`).
3. Sign in to the web app, open **Printers & Devices → Pair Daemon (Owner)**, enter the 8-character code, verify the 16-character fingerprint matches, and click **Approve & Pair Printer**.
4. Return to the terminal and enter `y` to confirm. The daemon saves `~/.config/printit/keys/printer.key` and `~/.config/printit/config.json` (`0600` permissions) and prints your **28-character Join Code** for sharing with members.

To rotate the join code later without changing printer keys:

```bash
python3 -m printit_daemon.setup --rotate-code
```

---

### 6. Running the Daemon Worker

Run from inside `apps/daemon` with your virtualenv active (or set `PYTHONPATH=apps/daemon` from the repo root):

```bash
python3 -m printit_daemon.worker
```

To run the daemon in the background on Linux without `sudo`, you can create a user-level `systemd` unit at `~/.config/systemd/user/printit-daemon.service`:

```ini
[Unit]
Description=PrintIt E2EE Printer Daemon
After=network-online.target cups.service

[Service]
WorkingDirectory=/path/to/PrintIt/apps/daemon
ExecStart=/path/to/PrintIt/apps/daemon/.venv/bin/python -m printit_daemon.worker
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

Then enable and start it:

```bash
systemctl --user daemon-reload
systemctl --user enable --now printit-daemon.service
```

---

## 6. Cloudflare Deployment Guide

The web app ships with [`wrangler.jsonc`](wrangler.jsonc) (`assets.directory = "./apps/web/dist"`, `not_found_handling = "single-page-application"`) and [`apps/web/public/_headers`](apps/web/public/_headers) (CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`).

* **Root directory:** `.`
* **Build command:** `npm run build`
* **Deploy command (Cloudflare Workers Static Assets):** `npx wrangler deploy` *(or output directory `apps/web/dist` for Cloudflare Pages)*
* **Build environment variables:** `NODE_VERSION=22`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`

---

## 7. Testing & Quality Assurance

```bash
# 1. Shared package & security lockdown Vitest suites (11 files, 51 tests)
npm test

# 2. TypeScript + Vite production build
npm run build

# 3. Python daemon Pytest suite (42 tests)
pytest apps/daemon
```

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, security invariants, and required CI checks before opening a pull request.

---

## License

This project is licensed under the **GNU General Public License v3.0 (`GPL-3.0`)** — see the [LICENSE](LICENSE) file for details.

> PrintIt is distributed in the hope that it will be useful, **WITHOUT ANY WARRANTY**; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE, and with no liability for any loss of data or damages arising from use of the software (see Sections 15 and 16 of [LICENSE](LICENSE)). Any modified or redistributed versions must retain attribution and be released under GPLv3.
