# Architecture 03: Job Lifecycle & State Machine

*Last updated: 2026-12-13*

## 1. State Machine Diagram

```mermaid
stateDiagram-v2
    [*] --> pending: User submits job
    pending --> cancelled: User cancels job
    pending --> expired: 72-hour TTL expires
    pending --> claimed: Daemon acquires atomic lease
    
    claimed --> pending: Lease expires (daemon crashed)
    claimed --> delayed: Printer out of paper / jammed
    claimed --> printing: Submitted to CUPS spool
    claimed --> failed: Integrity mismatch / corrupt blob

    delayed --> claimed: Hardware cleared & retried
    delayed --> failed: Unrecoverable hardware error

    printing --> printed: CUPS confirms completion
    printing --> failed: CUPS error / cancelled at printer

    printed --> [*]: Encrypted blobs purged
    failed --> [*]: Encrypted blobs purged
    cancelled --> [*]: Encrypted blobs purged
    expired --> [*]: Encrypted blobs purged
```

---

## 2. State Transition Legal Matrix

| From State | To State | Triggered By | Conditions & Rules |
|---|---|---|---|
| *(none)* | `pending` | User / PostgreSQL RPC | User is active member of `printer_id`. Manifest & blobs uploaded. |
| `pending` | `claimed` | Printer Daemon | Daemon acquires atomic lease (`lease_expires_at = NOW() + 2m`). |
| `pending` | `cancelled` | Submitting User | User cancels their own pending job before claim. |
| `pending` | `expired` | `pg_cron` worker | Job remained unprinted for > 72 hours. |
| `claimed` | `pending` | `pg_cron` worker | Lease expired without daemon renewing or progressing state. |
| `claimed` | `printing` | Printer Daemon | Decrypted & validated; queued to CUPS with `lp -t <jobId>`. |
| `claimed` | `failed` | Printer Daemon | Hash mismatch, invalid manifest, or decode failure. |
| `claimed` | `delayed` | Printer Daemon | CUPS reports `media-jam` or `media-empty`. Queue paused. |
| `delayed` | `claimed` | Printer Daemon | Hardware state clears; daemon resumes processing. |
| `printing` | `printed` | Printer Daemon | CUPS job leaves queue with successful exit status. |
| `printing` | `failed` | Printer Daemon | CUPS job aborted or crashed. |

---

## 3. Atomic Lease Protocol

To prevent double-claims, race conditions, or duplicate printing across distributed nodes:

```sql
-- Executed by Daemon claim RPC:
UPDATE public.print_jobs
SET 
    status = 'claimed',
    lease_expires_at = NOW() + INTERVAL '2 minutes',
    claimed_at = NOW(),
    updated_at = NOW()
WHERE 
    id = :job_id 
    AND printer_id = :authenticated_printer_id
    AND status IN ('pending', 'delayed')
RETURNING *;
```

If the daemon is still processing a large multi-page PDF after 90 seconds, it extends the lease by issuing a heartbeat lease extension (`UPDATE print_jobs SET lease_expires_at = NOW() + INTERVAL '2 minutes' WHERE id = :job_id AND status = 'claimed'`).

---

## 4. Local Daemon SQLite Journal & Crash Recovery

The daemon maintains an atomic local SQLite database on the Linux host (`/var/lib/printit/journal.db` or `~/.config/printit/journal.db`) with `0600` permissions and WAL (`Write-Ahead Logging`) mode.

### 4.1 SQLite Journal Schema
```sql
CREATE TABLE IF NOT EXISTS local_journal (
    job_id TEXT PRIMARY KEY,
    cups_job_id INTEGER,
    status TEXT NOT NULL, -- 'received', 'preparing', 'submitted', 'completed', 'failed'
    schema_version INTEGER NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_journal_status ON local_journal(status);
```

### 4.2 At-Most-Once Guarantee
Before downloading or processing any job:
1. The daemon checks `local_journal` for `job_id`. If it already exists in a terminal state (`completed` or `failed`), the daemon discards the remote job and does **NOT** reprint.
2. During restart after a crash:
   - Unfinished journal rows (`received`, `preparing`, `submitted`) are cross-referenced against active CUPS jobs using `lpstat -W all`.
   - If the CUPS status cannot definitively prove the document did not print: **the daemon will NEVER reprint.** It marks the local row and remote job as `failed: check the tray`.
