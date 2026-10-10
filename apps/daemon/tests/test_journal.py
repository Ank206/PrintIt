"""Unit tests for daemon SQLite journal and crash recovery."""

import tempfile
import unittest
from pathlib import Path
from printit_daemon.journal import PrintJournal


class TestPrintJournal(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp_dir.name) / "test_journal.db"
        self.journal = PrintJournal(self.db_path)

    def tearDown(self):
        self.tmp_dir.cleanup()

    def test_idempotent_lifecycle(self):
        job_id = "test-job-999"

        # Initially not processed
        self.assertFalse(self.journal.is_job_already_processed(job_id))

        # Record received
        self.journal.record_received(job_id)
        self.assertFalse(self.journal.is_job_already_processed(job_id))

        # Record submitting & submitted
        self.journal.record_submitting(job_id)
        self.journal.record_submitted(job_id, cups_job_id=42)
        self.assertTrue(self.journal.is_job_already_processed(job_id))

        # Complete
        self.journal.record_terminal(job_id, "completed")
        self.assertTrue(self.journal.is_job_already_processed(job_id))

    def test_unfinished_jobs_recovery(self):
        self.journal.record_received("crash-job-1")
        self.journal.record_submitting("crash-job-2")
        self.journal.record_terminal("finished-job", "completed")

        unfinished = self.journal.get_unfinished_jobs()
        unfinished_ids = [j["job_id"] for j in unfinished]
        self.assertIn("crash-job-1", unfinished_ids)
        self.assertIn("crash-job-2", unfinished_ids)
        self.assertNotIn("finished-job", unfinished_ids)


if __name__ == "__main__":
    unittest.main()
