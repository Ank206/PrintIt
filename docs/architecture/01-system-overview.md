# Architecture 01: System Overview & Data Flow

*Last updated: 2026-12-19*

## 1. Actors and Roles
- **User:** Authenticates via Supabase Auth (Email + Password with mandatory email confirmation, plus Magic Link fallback), joins printers via 28-character join codes, verifies & pins printer keys per device, customizes photo/PDF layouts, encrypts files client-side, and submits print jobs.
- **Printer Owner:** A user who paired a physical printer to their account via RFC 8628. Approves/rejects join requests, removes members, and receives alerts if the printer jams or runs out of paper.
- **Printer Daemon:** A dedicated background Python service running on a Linux laptop connected to a physical printer via USB. Operates with a scoped `daemon_token` (verified against `printer_secrets.auth_token_hash`) and a local X25519 private key (`0600`) that never leaves the laptop.

---

## 2. High-Level Component Topology

```mermaid
graph TB
    subgraph "Client Side (Browser / PWA)"
        UI["Web App (React + Vite)"]
        CryptoClient["libsodium WASM + keyPinning.ts<br/>(Client E2EE)"]
    end

    subgraph "Cloud Infrastructure (Cloudflare & Supabase)"
        CF["Cloudflare Workers Static Assets / Pages"]
        Auth["Supabase Auth<br/>(Email+Password / Magic Link)"]
        Edge["5 Deno Edge Functions<br/>(JOIN_CODE_PEPPER, 60s Signed URLs, Purge)"]
        DB[("PostgreSQL DB<br/>(Strict RLS, printer_secrets, RPCs, pg_cron)")]
        Storage[("Private Storage: print-job-vault<br/>(Encrypted Blobs Only)")]
        Realtime["Supabase Realtime<br/>(User-Scoped WebSockets)"]
    end

    subgraph "Printer Machine (Linux Laptop)"
        Daemon["Python 3.11+ Daemon<br/>(Outbound Polling)"]
        Journal[("SQLite Journal<br/>(WAL, 0600)")]
        CryptoDaemon["PyNaCl<br/>(RAM Decryption)"]
        Composer["Layout Engine<br/>(Pillow / ReportLab)"]
        CUPS["CUPS Spooler<br/>(lp, lpstat)"]
        Printer["USB Printer<br/>(Epson L380)"]
    end

    UI --> CF
    UI --> Auth
    UI --> DB
    UI --> Edge
    UI --> Realtime
    UI --> Storage
    CryptoClient -.-> UI

    Edge --> DB
    Edge --> Storage

    Daemon --> DB
    Daemon --> Edge
    Edge -- "60s Signed URLs" --> Storage
    Storage --> Daemon
    Daemon --> Journal
    Daemon --> CryptoDaemon
    CryptoDaemon --> Composer
    Composer --> CUPS
    CUPS --> Printer
```

---

## 3. End-to-End Workflow

```mermaid
sequenceDiagram
    autonumber
    actor User as User Browser
    participant Store as Private Storage (print-job-vault)
    participant DB as Postgres DB (RPCs)
    participant Edge as Deno Edge Functions
    participant Daemon as Linux Daemon
    participant CUPS as CUPS / Printer

    Note over User, Store: Job Submission Phase
    User->>User: Verify printer public key against local pinned fingerprint
    User->>User: Generate random 32-byte Job Key
    User->>User: Encrypt files with XChaCha20-Poly1305 (AAD = jobId + printerId)
    User->>User: Wrap Job Key with Printer Public Key (crypto_box_seal)
    User->>Store: Upload encrypted blobs (upsert: false) to jobs/<uid>/<jobId>/
    User->>DB: rpc_submit_print_job(printer_id, key_version, wrapped_key, paths)

    Note over Daemon, CUPS: Claim & Print Phase
    Daemon->>DB: rpc_claim_next_job(p_daemon_token, p_printer_id) (Atomic SKIP LOCKED lease)
    DB-->>Daemon: Lease granted (status: 'claimed', 5-min lease)
    Daemon->>DB: rpc_update_job_status(job_id, 'printing', ...)
    Daemon->>Edge: POST /daemon-job-blobs (action: 'sign_download')
    Edge-->>Daemon: 60s signed URLs for manifest.enc + file_*.enc
    Daemon->>Store: Download encrypted blobs into RAM
    Daemon->>Daemon: Unwrap Job Key via local private key
    Daemon->>Daemon: Decrypt & verify manifest hashes & AAD
    Daemon->>Daemon: Compose A4 layout + margin name footer
    Daemon->>Daemon: Journal state: 'submitting' (SQLite WAL)
    Daemon->>CUPS: lp -d <printer> -t <jobId> /dev/shm/printit_<jobId>.pdf
    Daemon->>Daemon: Journal state: 'submitted' (CUPS ID recorded) & unlink /dev/shm file

    Note over Daemon, Store: Completion & Purge
    CUPS-->>Daemon: Job printed successfully
    Daemon->>DB: rpc_update_job_status(job_id, 'printed', ...)
    Daemon->>Edge: POST /daemon-job-blobs (action: 'purge')
    Edge->>Store: Delete encrypted blobs immediately
    DB-->>User: User-scoped Realtime update: 'printed'
```

---

## 4. Architectural Boundaries
1. **Zero-Knowledge Cloud:** The backend database and storage never observe plaintext photos, documents, layout details, or job keys (non-content operational metadata such as job IDs, timestamps, and optional snapshot display name/phone remain in `print_jobs`).
2. **Trusted Printer Host Boundary:** The daemon decrypts in memory / `/dev/shm` and unlinks temporary PDFs immediately, but CUPS (`/var/spool/cups/`) and Linux swap (`/dev/shm` `tmpfs`) can touch disk unless the operator hardens the host (`PreserveJobFiles No`, encrypted swap / `swapoff`, and optionally `tmpfs` on `/var/spool/cups`).
3. **Outbound Only:** The printer daemon never listens on public ports. It establishes outbound HTTPS connections to Supabase (`rpc_claim_next_job` polling + Edge Function blob broker).
4. **No Admin Keys on Client or Daemon:** Neither the web app nor the Python daemon holds `SUPABASE_SERVICE_ROLE_KEY` or `JOIN_CODE_PEPPER`.
5. **Hardware Independence:** The daemon interacts with standard CUPS CLI commands (`lp`, `lpstat`, `cancel`), supporting Epson L380 and any CUPS-compatible printer.
