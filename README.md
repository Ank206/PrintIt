# PrintIt: End-to-End Encrypted Remote Printing System

[![PrintIt CI](https://github.com/anush-kapoor/PrintIt/actions/workflows/ci.yml/badge.svg)](https://github.com/anush-kapoor/PrintIt/actions/workflows/ci.yml)
[![Node Version](https://img.shields.io/badge/node-22.x-green.svg)](https://nodejs.org/)
[![Python Version](https://img.shields.io/badge/python-3.11%20%7C%203.12%20%7C%203.13-blue.svg)](https://www.python.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **PrintIt** is a zero-knowledge, end-to-end encrypted (E2EE) remote printing system. Users can upload photos and PDF documents from their mobile phones, tablets, or laptops, customize print layouts with interactive gesture controls (drag, pinch-to-zoom, rotate, fit-to-center/border), and send jobs to a physical printer connected to a remote Linux machine.
>
> **Core Security Guarantee:** Cloud infrastructure (Supabase PostgreSQL database and Storage buckets) **never holds readable plaintext files or keys**. Files are encrypted client-side in the browser WebAssembly runtime, decrypted exclusively in Linux RAM (`/dev/shm`), printed via CUPS, and instantly purged from cloud storage.

---

## Table of Contents

1. [Executive Summary & Key Features](#1-executive-summary--key-features)
2. [System Architecture & Data Flow](#2-system-architecture--data-flow)
   - [High-Level Component Topology](#high-level-component-topology)
   - [End-to-End Job Lifecycle & Cryptographic Sequence](#end-to-end-job-lifecycle--cryptographic-sequence)
   - [Cryptographic Primitives & Key Management](#cryptographic-primitives--key-management)
   - [RAM-Only Decryption & Defense-in-Depth](#ram-only-decryption--defense-in-depth)
3. [Codebase Navigation & Directory Map](#3-codebase-navigation--directory-map)
   - [Monorepo Structure](#monorepo-structure)
   - [Shared Package (`@printit/shared`)](#shared-package-printitshared)
   - [Web Application (`apps/web`)](#web-application-appsweb)
   - [Linux Printer Daemon (`apps/daemon`)](#linux-printer-daemon-appsdaemon)
   - [Backend & Database (`supabase/`)](#backend--database-supabase)
4. [Design Decision Records (DDRs) Quick Reference](#4-design-decision-records-ddrs-quick-reference)
5. [Local Development & Setup Guide](#5-local-development--setup-guide)
   - [System Prerequisites](#prerequisites)
   - [1. Monorepo Installation](#1-monorepo-installation)
   - [2. Supabase Backend Configuration](#2-supabase-backend-configuration)
   - [3. Web Client Configuration & Launch](#3-web-client-configuration--launch)
   - [4. Linux Printer Daemon Setup](#4-linux-printer-daemon-setup)
   - [5. Pairing Daemon with Web Owner](#5-pairing-daemon-with-web-owner)
   - [6. Running the Daemon Worker](#6-running-the-daemon-worker)
6. [Testing & Quality Assurance](#6-testing--quality-assurance)

---

## 1. Executive Summary & Key Features

* **Zero-Knowledge Cloud Infrastructure:** Raw documents and images are encrypted in the client browser with `XChaCha20-Poly1305` using an ephemeral 32-byte Job Key before hitting cloud storage. The symmetric Job Key is wrapped using `X25519` sealed box public-key cryptography (`crypto_box_seal`).
* **Interactive WYSIWYG A4 Canvas:** Real-time preview with 1-on-1, 2-on-1, 3-on-1, and 4-on-1 photo grid layouts. Touch gestures allow smooth pan, pinch-to-zoom, 90° rotation, and aspect ratio fitting (`cover` vs `contain`).
* **300 DPI Client-Side Slot Baking:** To prevent aspect-ratio translation errors between CSS transforms and the printer daemon, images are rasterized to exact 300 DPI target millimeter dimensions on an off-screen HTML5 `<canvas>` before encryption.
* **Document Printing:** Multi-page PDF printing with client-side PDF rendering (via `pdfjs-dist`) and custom page selection.
* **Hardened RFC 8628 Pairing Flow:** Physical printer pairing uses a dual-code scheme (a secret 256-bit device code in the CLI, an 8-character user code entered on the web, and a 10-character cryptographic fingerprint match) along with an interactive terminal reverse confirmation step.
* **Access Control & Join Codes:** Hybrid 22-character Crockford Base32 join codes bound to printer public keys (`SHA256(fingerprint + ":" + secret)`), protected by Cloudflare Turnstile bot deterrence and an owner approval queue.
* **Reliable Spooling & Resilient Journaling:** The Linux daemon runs a background worker with atomic database leasing (`FOR UPDATE SKIP LOCKED`), an atomic SQLite WAL journal for crash recovery, CUPS hardware status monitoring (paper jams, low ink, tray empty), and live notifications (Supabase Realtime WebSockets + in-app toast cards).

---

## 2. System Architecture & Data Flow

### High-Level Component Topology

```mermaid
flowchart TB
    subgraph client_tier ["Client Tier (Browser / PWA)"]
        UI["Web App (React 19 + Vite)"]
        CanvasBake["WYSIWYG 300 DPI Canvas Baker"]
        CryptoClient["libsodium WASM Engine"]
    end

    subgraph cloud_infra ["Cloud Infrastructure (Supabase)"]
        Auth["Supabase Auth (Email / Google)"]
        DB[("PostgreSQL 15+<br>(RLS, pg_cron, RPCs)")]
        Storage[("Supabase Storage<br>(Encrypted Blobs Only)")]
        Realtime["Supabase Realtime (WebSockets)"]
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

    UI --> Auth
    UI --> CanvasBake
    CanvasBake --> CryptoClient
    CryptoClient --> Storage
    UI --> DB
    DB --> Realtime

    Daemon --> Realtime
    Daemon --> DB
    Daemon --> Storage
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
    participant Store as Supabase Storage (Encrypted)
    participant DB as Supabase PostgreSQL (RPCs)
    participant Daemon as Linux Python Daemon
    participant CUPS as CUPS Spooler (lp)

    Note over User, Store: 1. Client-Side Preparation & Encryption
    User->>User: Bake photo slots to 300 DPI canvas blobs
    User->>User: Generate random 32-byte Job Key (CSPRNG)
    User->>User: Encrypt blobs with XChaCha20-Poly1305 (AAD = jobId + printerId)
    User->>User: Wrap Job Key with Printer X25519 Public Key (crypto_box_seal)
    User->>Store: Upload ciphertext blobs to /encrypted_blobs/
    User->>DB: rpc_submit_print_job(jobId, printerId, wrappedKey, manifest)

    Note over DB, Daemon: 2. Job Notification & Atomic Claim
    DB-->>Daemon: Realtime notification: new job available
    Daemon->>DB: rpc_claim_next_job(p_daemon_token, p_printer_id)
    DB-->>Daemon: Lease granted (status: 'claimed', 10-min lease)

    Note over Daemon, CUPS: 3. In-Memory Decryption & Spooling
    Daemon->>Store: Download encrypted blobs directly to /dev/shm
    Daemon->>Daemon: Unwrap 32-byte Job Key via local X25519 private key
    Daemon->>Daemon: Decrypt manifest & verify AAD and SHA-256 hashes in RAM
    Daemon->>Daemon: Compose A4 page (Pillow / ReportLab) & render footer stamp
    Daemon->>Daemon: Record state 'submitting' in SQLite WAL journal
    Daemon->>CUPS: Spool to printer queue via lp -d Epson_L380
    Daemon->>DB: rpc_update_job_status('printing')

    Note over Daemon, Store: 4. Completion & Cryptographic Shredding
    CUPS-->>Daemon: CUPS job completed successfully
    Daemon->>DB: rpc_update_job_status('printed')
    Daemon->>Daemon: Securely wipe & unlink all files in /dev/shm
    DB->>Store: Immediately purge encrypted blobs from cloud storage
    DB-->>User: Realtime alert: 'Your print is ready'
```

---

### Cryptographic Primitives & Key Management

| Operation | Primitive / Standard | Implementation | Purpose & Binding |
| :--- | :--- | :--- | :--- |
| **Payload Encryption** | `crypto_aead_xchacha20poly1305_ietf` | `libsodium-wrappers` (WASM) / `PyNaCl` | Symmetric authenticated encryption for files and manifests. |
| **AAD Binding** | Additional Authenticated Data | Bound to `jobId`, `printerId`, `fileIndex` | Prevents ciphertext tampering, replay, and cross-printer injection attacks. |
| **Key Wrapping** | `crypto_box_seal` (X25519) | Ephemeral Curve25519 + Blake2b + XSalsa20 | Wraps the 32-byte Job Key to the printer's static public key without exposing sender identity. |
| **Key Fingerprint** | BLAKE2b (10-char Crockford Base32) | `format_fingerprint()` | Human-verifiable fingerprint (`XXXX-XXXX-XX`) verified during pairing and join flows. |
| **Integrity Hashing** | SHA-256 (NIST FIPS 180-4) | Hardware `crypto.subtle` + `pureSha256Hex` | Manifest file integrity verification and deterministic join code candidate hashing. |
| **Join Code Hash** | `SHA256(fingerprint + ":" + secret)` | Constant-time SQL equality | Prevents precomputed rainbow tables across printers while allowing indexed DB lookups. |

---

### RAM-Only Decryption & Defense-in-Depth

1. **Zero-Disk Invariant:** Plaintext files and decrypted layouts are created strictly within `/dev/shm` (Linux shared-memory RAM filesystem) or in-memory byte buffers (`io.BytesIO`).
2. **Immediate Shredding:** As soon as CUPS accepts the spooled file or on error, files in `/dev/shm` are wiped and unlinked.
3. **No Cloud Leakage:** Supabase holds only ciphertext blobs. The private key never leaves `~/.config/printit/keys/printer.key` (`0600` permissions on the local host).
4. **Scoped Daemon Identity:** The daemon authenticates to Supabase RPCs using a high-entropy 256-bit token (`p_daemon_token`) verified against `auth_token_hash`. It never has access to the owner's password or Supabase `service_role` keys.

---

## 3. Codebase Navigation & Directory Map

### Monorepo Structure

```
PrintIt/
├── package.json                    # Monorepo configuration (npm workspaces)
├── AGENTS.md                       # AI agent behavioral rules and guidelines
├── AI_CONTEXT.md                   # Core project summary and technical orientation
├── cloudprint-v1-agent-brief.md    # Product specifications and milestones
├── docs/
│   ├── architecture/               # System architecture specifications (01 - 05)
│   └── decisions/                  # Design Decision Records (0001 - 0019)
├── packages/
│   └── shared/                     # @printit/shared: schemas, crypto, layout geometry
├── apps/
│   ├── web/                        # React 19 + Vite PWA frontend
│   └── daemon/                     # Python 3.11+ CUPS print daemon
└── supabase/
    ├── full_schema.sql             # Consolidated PostgreSQL schema, RLS & RPCs
    └── migrations/                 # Incremental schema migration history
```

---

### Shared Package (`@printit/shared`)

*Path:* [`packages/shared/`](file:///home/anush-kapoor/Documents/PrintIt/packages/shared/)

The foundational TypeScript package shared between the web application, tests, and toolchains.

* **`src/types/index.ts`**: TypeScript definitions for `Job`, `Printer`, `Profile`, `Membership`, `PrintLayout`, and error codes.
* **`src/schemas/`**: Strict [Zod](https://zod.dev/) validation schemas:
  * `manifest.ts`: Validates unencrypted and encrypted job manifests.
  * `joinCode.ts`: Validates 22-char Crockford Base32 join codes and extracts fingerprint/secret segments.
  * `profile.ts`: Validates user profiles (username regex, display names, phone formats).
  * `pairing.ts`: Schemas for RFC 8628 pairing payloads and device verification codes.
  * `jobSubmission.ts`: Parameters for `rpc_submit_print_job`.
* **`src/crypto/`**:
  * `clientEncryption.ts`: Browser-side Libsodium WASM encryption engine for files, manifests, and key wrapping.
  * `sha256.ts`: Dual-mode SHA-256 implementation delegating to `crypto.subtle` in HTTPS and falling back to a pure FIPS 180-4 implementation in non-secure HTTP dev contexts.
  * `constants.ts`: Cryptographic constants and AAD prefix templates.
* **`src/layout/dimensions.ts`**: Millimeter-accurate geometry for A4 paper (`210mm x 297mm`) at 300 DPI, slot positioning, gap spacing, and margin bounds for 1-on-1, 2-on-1, 3-on-1, and 4-on-1 layouts.
* **`src/utils/uuid.ts`**: CSPRNG UUID generator (`safeRandomUUID`) using `crypto.getRandomValues()` with no external dependencies and a strict prohibition on `Math.random()`.
* **`test/`**: Comprehensive Vitest test suite testing schema validation, SHA-256 parity, UUID generation, and all threat cases.

---

### Web Application (`apps/web`)

*Path:* [`apps/web/`](file:///home/anush-kapoor/Documents/PrintIt/apps/web/)

A mobile-first Progressive Web App (PWA) built with React 19, TypeScript, and Vite.

* **`src/App.tsx`**: Main application container orchestrating state, auth sessions, printer selection, active layout selection, and modals.
* **`src/components/`**:
  * `A4PreviewSheet.tsx`: True-aspect-ratio A4 preview sheet supporting multi-touch gestures (drag, pinch-to-zoom, rotate, fit-to-center/border) across multiple layout slots.
  * `LayoutSelectorBar.tsx`: Bottom horizontal selector for choosing between 1-on-1, 2-on-1, 3-on-1, and 4-on-1 layouts.
  * `ControlsCard.tsx`: Print controls (color/grayscale, quality, copies, name stamp toggle, target printer selector).
  * `DocumentsTab.tsx` & `PdfCanvasPreview.tsx`: Document upload and multi-page canvas rendering engine powered by `pdfjs-dist`.
  * `FinalPreviewModal.tsx`: Confirmation review screen displaying final baked layout slots prior to cryptographic submission.
  * `JoinPrinterModal.tsx`: Two-mode modal supporting (1) joining an existing printer via 22-char join code, and (2) pairing a new physical daemon via 8-char RFC 8628 code.
  * `HistoryModal.tsx`: User print queue, job status history, and job cancellation triggers.
  * `ProfileModal.tsx`: Profile customization and member approval management for printer owners.
  * `LoginScreen.tsx` & `OnboardingScreen.tsx`: Supabase authentication and initial username/display name registration.
  * `ToastNotification.tsx`: In-app notification cards for real-time print updates and printer hardware alerts.
* **`src/services/`**:
  * `supabaseClient.ts`: Supabase client instance, RPC wrappers, storage upload handlers, and authentication listeners.
  * `realtime.ts`: Supabase Realtime channel subscriptions for live job status updates and hardware events.
* **`src/utils/imageBaker.ts`**: WYSIWYG 300 DPI canvas rasterizer that transforms user touch adjustments (rotation, scale, crop offsets) into high-resolution sRGB JPEG blobs before encryption.

---

### Linux Printer Daemon (`apps/daemon`)

*Path:* [`apps/daemon/`](file:///home/anush-kapoor/Documents/PrintIt/apps/daemon/)

A lightweight, robust background daemon written in Python 3.11+ that communicates with Supabase and spools jobs to CUPS.

* **`printit_daemon/setup.py`**:
  * Interactive CLI pairing tool implementing RFC 8628.
  * Generates X25519 keypair, 10-char fingerprint, 8-char `user_code`, 256-bit `device_code`, and a secure `daemon_token`.
  * Registers pairing request with Supabase, polls for owner web approval, and requests reverse confirmation in the terminal before saving config to `~/.config/printit/config.json` (`0600`).
* **`printit_daemon/worker.py`**:
  * Core daemon polling loop.
  * Leases jobs via `rpc_claim_next_job` using atomic database locks (`SKIP LOCKED`).
  * Downloads encrypted blobs directly to `/dev/shm`, unwraps keys, verifies manifests and file hashes, composes pages, spools to CUPS, and reports state transitions.
* **`printit_daemon/composer.py`**:
  * Image and layout composition engine using Pillow (`PIL`) and `reportlab`.
  * Generates 300 DPI A4 sheets (`2480 x 3508` px) matching `@printit/shared` specifications.
  * Renders opt-in name stamp footer in the bottom margin outside photo slots.
* **`printit_daemon/decryptor.py`**:
  * PyNaCl decryption engine.
  * Unwraps sealed box Job Keys, decrypts XChaCha20-Poly1305 manifests and files, verifies AAD and SHA-256 hashes, and rejects tampered payloads.
* **`printit_daemon/cups_client.py`**:
  * Interface to local CUPS spooler (`lp`, `lpstat`, `cancel`).
  * Detects installed printers, tracks hardware errors (paper jam, tray empty, printer offline), and reports events back to the server.
* **`printit_daemon/journal.py`**:
  * Local SQLite WAL journal (`~/.config/printit/journal.db`) providing idempotency, crash recovery, and 30-day print logging.
* **`tests/`**: Pytest test suite covering composition, crypto cross-language compatibility, CUPS execution mocking, and threat matrix verification.

---

### Backend & Database (`supabase/`)

*Path:* [`supabase/`](file:///home/anush-kapoor/Documents/PrintIt/supabase/)

* **`full_schema.sql`**: Consolidated PostgreSQL migration containing all tables, constraints, triggers, RLS policies, and RPC functions:
  * **Tables:** `profiles`, `printers`, `printer_memberships`, `print_jobs`, `printer_pairing_requests`, `printer_events`, `storage_purge_queue`.
  * **Stored Procedures (RPCs):**
    * `rpc_start_pairing`, `rpc_poll_pairing`, `rpc_get_pairing_info`, `rpc_approve_pairing`, `rpc_confirm_pairing` (RFC 8628 Device Pairing Flow).
    * `rpc_request_join_printer`, `rpc_approve_member`, `rpc_remove_member` (Membership & access control).
    * `rpc_submit_print_job`, `rpc_claim_next_job`, `rpc_update_job_status` (Job pipeline & atomic leasing).
    * `rpc_report_printer_event` (Hardware error dispatch).

---

## 4. Design Decision Records (DDRs) Quick Reference

The architecture of PrintIt is governed by formal Design Decision Records located in [`docs/decisions/`](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/):

| DDR | Title | Summary & Decision |
| :--- | :--- | :--- |
| **0001** | Backend & Database | Supabase (PostgreSQL with RLS, `SECURITY DEFINER` RPCs, Storage, Realtime). |
| **0002** | Daemon Language | Python 3.11+ running as `systemd` service, Pillow layout composition, SQLite WAL journal. |
| **0003** | Cryptographic Scheme | `XChaCha20-Poly1305` for files/manifest + `X25519` sealed box for key wrapping + Crockford Base32 fingerprints. |
| **0004** | Notifications | Supabase Realtime for in-app toasts (Web Push superseded by DDR 0019). |
| **0005** | Encryption Timing | Unified pipeline: End-to-end encryption active from Milestone 4; no plaintext transition states. |
| **0006** | Daemon Pairing Flow | RFC 8628 Device Flow with secret `device_code`, 8-char `user_code`, and operator terminal reverse confirmation. |
| **0007** | Membership Flow | Hybrid 22-char join code + owner approval queue (`pending_approval` -> `active`). |
| **0008** | Name Stamp Placement | Rendered in the page bottom margin outside photo slots; opt-in toggle per job. |
| **0009** | Retention & Expiry TTL | Immediate cloud storage blob purge on completion; 72h unprinted TTL via `pg_cron`; 30-day local SQLite journal. |
| **0010** | Realtime & Push Pipeline | Realtime WebSocket presence for live updates (Web Push / Deno Edge Function removed in DDR 0019). |
| **0011** | Mobile-First UI Scaling | Scaled viewport containment preventing horizontal overflow on small mobile touchscreens. |
| **0012** | Photo Edit Mode | Isolated gesture interactions to prevent canvas touch events from triggering page scroll. |
| **0013** | Gesture Architecture | Pinch-to-zoom, pan offset clamping, and 90° rotation step handling. |
| **0014** | Hardening & Abuse Mitigation | Turnstile verification, DB rate limiting counters, and stale job lease reconciliation. |
| **0015** | Pairing Bridge & Identity | Scoped daemon authentication token (`auth_token_hash`) removing any need for master credentials on the daemon. |
| **0016** | Worker Dispatch & Ordering | Printers sorted by `last_seen_at DESC` with deduplication, ensuring jobs target active online daemons. |
| **0017** | LAN Dev Testing & HTTPS | Added standalone FIPS 180-4 pure SHA-256 fallback for non-secure HTTP contexts (`192.168.x.x`) during LAN development. |
| **0018** | WYSIWYG Canvas Baking | Off-screen 300 DPI HTML5 `<canvas>` baking on the client, eliminating coordinate translation drift in Pillow. |
| **0019** | Remove Deno & Web Push | Removed `supabase/functions/` (Deno) and Web Push subsystem; all backend logic lives in Postgres RPCs & Realtime. |

---

## 5. Local Development & Setup Guide

Follow these instructions to run the entire PrintIt ecosystem locally on your development machine.

### Prerequisites

* **Node.js:** v20.x or v22.x (with `npm` v10+)
* **Python:** v3.11, v3.12, or v3.13
* **CUPS:** Common Unix Printing System (standard on Linux; installed via `apt install cups cups-client`)
* **Supabase:** An active Supabase project (cloud project or local Supabase CLI)

---

### 1. Monorepo Installation

Clone the repository and install root and workspace dependencies:

```bash
git clone https://github.com/anush-kapoor/PrintIt.git
cd PrintIt

# Install Node dependencies across all workspaces (@printit/shared, @printit/web)
npm install
```

---

### 2. Supabase Backend Configuration

1. In your Supabase project dashboard (or local Supabase instance), open the **SQL Editor**.
2. Copy and execute the contents of [`supabase/full_schema.sql`](file:///home/anush-kapoor/Documents/PrintIt/supabase/full_schema.sql). This configures all tables, indexes, triggers, RLS policies, and RPC functions.
3. In the Supabase Dashboard, navigate to **Storage**:
   * Verify or create a **private** bucket named `encrypted_blobs`.
   * Confirm that RLS is active on storage (policies in `full_schema.sql` govern upload/download access).
4. Navigate to **Project Settings -> API** and retrieve:
   * **Project URL** (`https://<project-ref>.supabase.co`)
   * **Anon Public Key** (`eyJ...`)

---

### 3. Web Client Configuration & Launch

1. Create a `.env` file in `apps/web/`:

```bash
cp apps/web/.env.example apps/web/.env
```

2. Edit `apps/web/.env` and supply your Supabase credentials:

```ini
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your-anon-public-key>
```

3. Build the shared package and start the Vite development server:

```bash
# Start Vite development server (accessible over LAN via --host)
npm run dev
```

The web application is now running at `http://localhost:5173`. Open it in your browser, create an account, and complete the profile onboarding step.

---

### 4. Linux Printer Daemon Setup

1. Open a new terminal and navigate to `apps/daemon/`:

```bash
cd apps/daemon
```

2. Create and activate a Python virtual environment:

```bash
python3 -m venv .venv
source .venv/bin/activate
```

3. Install the required Python packages:

```bash
pip install -r requirements.txt
```

4. Configure the daemon environment variables by copying `.env.example`:

```bash
cp .env.example .env
```

Edit `apps/daemon/.env` with your Supabase credentials:

```ini
SUPABASE_URL=https://<your-project-ref>.supabase.co
SUPABASE_ANON_KEY=<your-anon-public-key>
```

5. Verify that CUPS is installed and running on your Linux host:

```bash
lpstat -r
# Output should show: scheduler is running

lpstat -p
# Lists your configured printers (e.g. Epson_L380)
```
*(If testing without a physical printer, the daemon runs in mock/preview mode automatically).*

---

### 5. Pairing Daemon with Web Owner

PrintIt uses the RFC 8628 Device Pairing Flow to link the Linux daemon to your user account.

1. In your daemon virtual environment terminal, run the interactive setup tool:

```bash
python3 -m printit_daemon.setup
```

2. The CLI will output an **8-character pairing code** and a **10-character key fingerprint**:

```text
==============================================================
           PRINTIT DAEMON SETUP (Epson L380 / Linux)
==============================================================
[*] Target Printer: Epson_L380
[*] Generating X25519 cryptographic keypair...
[*] Public Key Fingerprint: 4K9J-AB12-XY
[*] User Pairing Code:      ABCD-EFGH

Waiting for approval in the PrintIt Web App...
```

3. In your browser (logged into the web client):
   * Click **Printers** in the top header.
   * Click **Pair a Printer**.
   * Enter the 8-character pairing code shown in the terminal (`ABCD-EFGH`).
   * Verify that the fingerprint displayed on screen matches your terminal.
   * Click **Approve Printer**.

4. Return to your terminal. The CLI will detect the approval and ask for reverse confirmation:

```text
[+] Pairing request approved by @username (Display Name)!
Do you want to accept this pairing and connect to this account? [y/N]: y
```

5. Type `y` and hit Enter. The daemon saves its scoped credentials and private key to `~/.config/printit/config.json` with strict `0600` permissions.

---

### 6. Running the Daemon Worker

With the printer paired, start the background worker:

```bash
# Run from apps/daemon with .venv activated:
python3 -m printit_daemon.worker
```

The daemon will log:
```text
==============================================================
          PRINTIT DAEMON WORKER STARTED (Epson_L380)
==============================================================
[*] Printer ID:    47fe163e-378d-4364-870b-cefdd63bddac
[*] Polling Interval: 3s
[*] Listening for print jobs...
```

You can now select layouts on the web client, customize images or PDFs, and hit **Print**. The daemon will claim the job, decrypt it in `/dev/shm`, compose the A4 page, and spool it to CUPS.

---

## 6. Testing & Quality Assurance

PrintIt includes exhaustive automated test suites across both JavaScript/TypeScript and Python codebases, verifying schemas, cryptography, and all 23 threat vectors.

### 1. Run Shared Package & TypeScript Tests

```bash
npm run test
```
*Executes 9 Vitest suites (44+ tests) covering manifest schemas, join code parsing, layout geometry, NIST SHA-256 compatibility, and client-side encryption.*

### 2. Run Python Daemon Tests

```bash
source apps/daemon/.venv/bin/activate
pytest apps/daemon
```
*Executes 35 Pytest tests covering Pillow composition, PyNaCl decryption, CUPS client mocking, SQLite journaling, and cross-language cryptographic verification.*

### 3. Build Monorepo Workspaces

```bash
npm run build
```
*Compiles `@printit/shared` TypeScript definitions and bundles `@printit/web` production assets with Vite.*

---

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.

