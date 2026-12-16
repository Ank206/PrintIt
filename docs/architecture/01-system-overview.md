# Architecture 01: System Overview & Data Flow

*Last updated: 2026-12-13*

## 1. Actors and Roles
- **User:** Authenticates via Supabase Auth (Email/Google), joins printers via join codes, customizes photo layouts with interactive preview, encrypts files client-side, and submits print jobs.
- **Printer Owner:** A user who paired a physical printer to their account. Manages the printer, approves/rejects join requests, can pause or remove members, and receives alerts if the printer jams or runs out of paper.
- **Printer Daemon:** A dedicated background service running on a Linux laptop connected to the physical printer via USB. Operates with a scoped device identity (`role: 'printer'`) and a local private key that never leaves the laptop.

---

## 2. High-Level Component Topology

```mermaid
graph TB
    subgraph "Client Side (Browser / PWA)"
        UI["Web App (React + Vite)"]
        CryptoClient["libsodium WASM<br/>(Client E2EE)"]
    end

    subgraph "Cloud Infrastructure (Supabase & Cloudflare)"
        CF["Cloudflare Pages (Static Hosting)"]
        Auth["Supabase Auth"]
        DB[("PostgreSQL DB<br/>(Tables, RLS, RPCs, pg_cron)")]
        Storage[("Supabase Storage<br/>(Encrypted Blobs Only)")]
        Realtime["Supabase Realtime<br/>(WebSockets)"]
    end

    subgraph "Printer Machine (Linux Laptop)"
        Daemon["Python 3.11 Daemon<br/>(Outbound Connection)"]
        Journal[("SQLite Journal<br/>(WAL, /dev/shm)")]
        CryptoDaemon["PyNaCl<br/>(RAM Decryption)"]
        Composer["Layout Engine<br/>(Pillow / ReportLab)"]
        CUPS["CUPS Spooler<br/>(lp, lpstat)"]
        Printer["USB Printer<br/>(Epson L380)"]
    end

    UI --> CF
    UI --> Auth
    UI --> DB
    UI --> Storage
    CryptoClient -.-> UI

    Daemon --> Realtime
    Daemon --> DB
    Daemon --> Storage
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
    participant DB as Postgres DB (RPCs)
    participant Store as Cloud Storage
    participant Daemon as Linux Daemon
    participant CUPS as CUPS / Printer

    Note over User, Store: Job Submission Phase
    User->>User: Generate random 32-byte Job Key
    User->>User: Encrypt files with XChaCha20-Poly1305 (AAD = jobId + printerId)
    User->>User: Wrap Job Key with Printer Public Key (crypto_box_seal)
    User->>Store: Upload encrypted blobs
    User->>DB: rpc_submit_print_job(wrappedKey, manifestPath, encryptedFileRefs)
    DB-->>Daemon: Realtime notification: new pending job

    Note over Daemon, CUPS: Claim & Print Phase
    Daemon->>DB: rpc_claim_next_job(p_daemon_token, p_printer_id) (Atomic SQL lease)
    DB-->>Daemon: Lease granted (status: 'claimed')
    Daemon->>Store: Download encrypted blobs to /dev/shm
    Daemon->>Daemon: Unwrap Job Key via local private key
    Daemon->>Daemon: Decrypt & verify manifest hashes & AAD
    Daemon->>Daemon: Compose A4 layout + margin name footer
    Daemon->>Daemon: Journal state: 'submitting' (SQLite WAL)
    Daemon->>CUPS: lp -d Epson_L380 -t jobId file.pdf
    Daemon->>Daemon: Journal state: 'submitted' (CUPS ID recorded)
    Daemon->>DB: rpc_update_job_status('printing')

    Note over Daemon, Store: Completion & Purge
    CUPS-->>Daemon: Job printed successfully
    Daemon->>DB: rpc_update_job_status('printed')
    Daemon->>Daemon: Wipe /dev/shm temp files
    DB->>DB: Trigger stages paths in storage_cleanup_queue
    DB-->>User: Realtime notification: 'printed'
```

---

## 4. Architectural Boundaries
1. **Zero-Knowledge Cloud:** The backend database and storage never observe plaintext photos, documents, layout details, or job keys.
2. **Outbound Only:** The printer daemon never listens on public ports. It establishes outbound TLS connections to Supabase (WebSocket + HTTPS).
3. **Hardware Independence:** The daemon interacts with standard CUPS CLI commands (`lp`, `lpstat`, `cancel`), allowing it to support Epson L380 and any CUPS-compatible printer.
