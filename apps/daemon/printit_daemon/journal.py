"""
Local SQLite Journal for the PrintIt Linux Daemon.
Guarantees at-most-once printing and crash recovery via WAL mode and 0600 permissions.
"""

import os
import stat
import sqlite3
from pathlib import Path
from typing import Optional, List, Dict, Any

DEFAULT_JOURNAL_PATH = Path.home() / ".config" / "printit" / "journal.db"


class PrintJournal:
    """Manages idempotent job execution state and CUPS crash recovery."""

    def __init__(self, db_path: Path = DEFAULT_JOURNAL_PATH):
        self.db_path = db_path
        self._init_db()

    def _init_db(self) -> None:
        """Initializes SQLite database with strict permissions and WAL mode."""
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(self.db_path.parent, stat.S_IRWXU)  # 0700

        with sqlite3.connect(self.db_path) as conn:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.execute("PRAGMA synchronous = NORMAL;")
            conn.execute("""
                CREATE TABLE IF NOT EXISTS local_journal (
                    job_id TEXT PRIMARY KEY,
                    cups_job_id INTEGER,
                    status TEXT NOT NULL,
                    schema_version INTEGER NOT NULL DEFAULT 1,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_journal_status ON local_journal(status);")

        # Set 0600 permissions on database file
        if self.db_path.exists():
            os.chmod(self.db_path, stat.S_IRUSR | stat.S_IWUSR)

    def is_job_already_processed(self, job_id: str) -> bool:
        """Returns True if the job has already been spooled, completed, or failed."""
        with sqlite3.connect(self.db_path) as conn:
            cursor = conn.execute(
                "SELECT status FROM local_journal WHERE job_id = ?;", (job_id,)
            )
            row = cursor.fetchone()
            if row and row[0] in ("submitted", "completed", "failed"):
                return True
            return False

    def record_received(self, job_id: str, schema_version: int = 1) -> None:
        """Records job receipt before any network decryption."""
        with sqlite3.connect(self.db_path) as conn:
            conn.execute("""
                INSERT INTO local_journal (job_id, status, schema_version, updated_at)
                VALUES (?, 'received', ?, CURRENT_TIMESTAMP)
                ON CONFLICT(job_id) DO UPDATE SET status = 'received', updated_at = CURRENT_TIMESTAMP;
            """, (job_id, schema_version))

    def record_submitting(self, job_id: str) -> None:
        """Records state transition when sending to CUPS spool."""
        with sqlite3.connect(self.db_path) as conn:
            conn.execute("""
                INSERT INTO local_journal (job_id, status, updated_at)
                VALUES (?, 'submitting', CURRENT_TIMESTAMP)
                ON CONFLICT(job_id) DO UPDATE SET status = 'submitting', updated_at = CURRENT_TIMESTAMP;
            """, (job_id,))

    def record_submitted(self, job_id: str, cups_job_id: int) -> None:
        """Records CUPS job ID once `lp` successfully returns."""
        with sqlite3.connect(self.db_path) as conn:
            conn.execute("""
                UPDATE local_journal
                SET status = 'submitted', cups_job_id = ?, updated_at = CURRENT_TIMESTAMP
                WHERE job_id = ?;
            """, (cups_job_id, job_id))

    def record_terminal(self, job_id: str, status: str) -> None:
        """Records final completion status ('completed' or 'failed')."""
        with sqlite3.connect(self.db_path) as conn:
            conn.execute("""
                UPDATE local_journal
                SET status = ?, updated_at = CURRENT_TIMESTAMP
                WHERE job_id = ?;
            """, (status, job_id))

    def get_unfinished_jobs(self) -> List[Dict[str, Any]]:
        """Returns all jobs interrupted mid-process for crash recovery reconciliation."""
        with sqlite3.connect(self.db_path) as conn:
            conn.row_factory = sqlite3.Row
            cursor = conn.execute("""
                SELECT job_id, cups_job_id, status, created_at
                FROM local_journal
                WHERE status IN ('received', 'submitting', 'submitted');
            """)
            return [dict(row) for row in cursor.fetchall()]

    def prune_old_entries(self, retention_days: int = 30) -> int:
        """Prunes journal records older than the agreed retention window (30 days)."""
        with sqlite3.connect(self.db_path) as conn:
            cursor = conn.execute("""
                DELETE FROM local_journal
                WHERE created_at < datetime('now', '-' || ? || ' days')
                  AND status IN ('completed', 'failed');
            """, (retention_days,))
            return cursor.rowcount
