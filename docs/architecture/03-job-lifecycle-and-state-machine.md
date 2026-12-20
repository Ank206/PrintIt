# Architecture 03: Job Lifecycle & State Machine

*Last updated: 2026-12-19*

## 1. State Machine Diagram

```mermaid
stateDiagram-v2
    [*] --> pending: User submits job
    pending --> cancelled: User cancels job (cancel-print-job)
    pending --> expired: 72-hour TTL expires
    pending --> claimed: Daemon acquires atomic lease
    
    claimed --> pending: 5-min lease expires (daemon crashed)
    claimed --> delayed: Printer out of paper / jammed
    claimed --> printing: Submitted for download & spooling
    claimed --> failed: Integrity mismatch / corrupt blob

    delayed --> claimed: Hardware cleared & retried
    delayed --> failed: Unrecoverable hardware error

    printing --> printed: CUPS confirms completion (printed_at stamped)
    printing --> failed: CUPS error / download or decryption failure

    printed --> [*]: Encrypted blobs purged
    failed --> [*]: Encrypted blobs purged
    cancelled --> [*]: Encrypted blobs purged
    expired --> [*]: Encrypted blobs purged
```

---

## 2. State Transition Legal Matrix

| From State | To State | Triggered By | Conditions & Rules |
|---|---|---|---|
| *(none)* | `pending` | `rpc_submit_print_job` | Authenticated user (`auth.uid()`), active member/owner of `printer_id`, `key_version` matches. |
| `pending` | `claimed` | Printer Daemon (`rpc_claim_next_job`) | Daemon acquires atomic `FOR UPDATE SKIP LOCKED` lease (`lease_expires_at = NOW() + 5m`). |
| `pending` | `cancelled` | `cancel-print-job` / `rpc_cancel_job` | Submitting user cancels their own `pending` job; blobs immediately purged. |
| `pending` / `claimed` | `expired` | `pg_cron` reconciler | Job remained unprinted for > 72 hours. |
| `claimed` | `pending` | `pg_cron` reconciler | 5-minute lease expired without progressing state. |
| `claimed` | `printing` | Printer Daemon (`rpc_update_job_status`) | Daemon transitions job before fetching signed URLs and spooling to CUPS. |
| `claimed` / `printing` | `failed` | Printer Daemon (`rpc_update_job_status`) | Signed-URL download failure, AEAD/SHA-256 integrity mismatch, or CUPS failure; blobs purged. |
| `printing` | `printed` | Printer Daemon (`rpc_update_job_status`) | CUPS job spooled; `printed_at = NOW()` stamped; `daemon-job-blobs` purges storage objects. |

---

## 3. Atomic Lease Protocol

To prevent double-claims, race conditions, or duplicate printing:

```sql
SELECT * INTO v_job
FROM public.print_jobs
WHERE printer_id = v_daemon_printer_id
  AND status = 'pending'
ORDER BY created_at ASC
LIMIT 1
FOR UPDATE SKIP LOCKED;

UPDATE public.print_jobs
SET
    status = 'claimed',
    claimed_at = NOW(),
    lease_expires_at = NOW() + INTERVAL '5 minutes'
WHERE id = v_job.id;
```

---

## 4. Local Daemon SQLite Journal & Crash Recovery

The daemon maintains an atomic local SQLite database on the Linux host (`~/.config/printit/journal.db`) with `0600` permissions and WAL (`Write-Ahead Logging`) mode.

### 4.1 SQLite Journal Schema
```sql
CREATE TABLE IF NOT EXISTS local_journal (
    job_id TEXT PRIMARY KEY,
    cups_job_id INTEGER,
    status TEXT NOT NULL, -- 'received', 'submitting', 'submitted', 'completed', 'failed'
    schema_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_journal_status ON local_journal(status);
```

### 4.2 At-Most-Once Guarantee
Before downloading or processing any job:
1. `PrintJournal.is_job_already_processed(job_id)` checks `local_journal`. If `status IN ('submitted', 'completed', 'failed')`, the daemon skips spooling so it **never** double-prints.
2. Temporary composed PDFs in `/dev/shm/printit_<jobId>.pdf` are deleted inside a `finally:` block immediately after `lp` returns or raises.
3. Terminal statuses (`printed`, `failed`, `cancelled`, `expired`) both enqueue paths into `storage_cleanup_queue` via trigger (`handle_job_terminal_cleanup`) and trigger immediate deletion from `print-job-vault` via Edge Functions (`daemon-job-blobs` / `cancel-print-job`).
