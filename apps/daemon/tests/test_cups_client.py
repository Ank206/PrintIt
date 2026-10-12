"""
Unit tests for CUPSClient hardware status parsing, job submission, and cancellation.
"""

import unittest
from unittest.mock import patch, MagicMock
from printit_daemon.cups_client import CUPSClient


class TestCUPSClient(unittest.TestCase):
    def setUp(self):
        self.cups = CUPSClient(default_printer="Epson_L380")

    @patch("subprocess.run")
    def test_submit_job_success(self, mock_run):
        mock_run.return_value = MagicMock(
            returncode=0,
            stdout="request id is Epson_L380-42 (1 file(s))\n",
            stderr=""
        )

        job_id = self.cups.submit_job(
            file_path="/dev/shm/test.pdf",
            job_id="job-uuid-123",
            copies=2,
            color=True
        )

        self.assertEqual(job_id, 42)
        mock_run.assert_called_once()
        args = mock_run.call_args[0][0]
        self.assertIn("-d", args)
        self.assertIn("Epson_L380", args)
        self.assertIn("-n", args)
        self.assertIn("2", args)

    @patch("subprocess.run")
    def test_submit_job_parsing_edge_cases(self, mock_run):
        # Case 1: Printer name with digits and hyphen (must not capture printer model or file count)
        mock_run.return_value = MagicMock(returncode=0, stdout="request id is Epson-L380-999 (1 file(s))\n", stderr="")
        self.assertEqual(self.cups.submit_job("/dev/shm/test.pdf", "job-1"), 999)

        # Case 2: Destination-less raw job ID format
        mock_run.return_value = MagicMock(returncode=0, stdout="request id is 842 (1 file(s))\n", stderr="")
        self.assertEqual(self.cups.submit_job("/dev/shm/test.pdf", "job-2"), 842)

    @patch("subprocess.run")
    def test_get_job_state_completed(self, mock_run):
        mock_run.return_value = MagicMock(
            returncode=0,
            stdout="Epson_L380-42 user 1024 Thu Oct 10 20:00:00 2026 completed\n",
            stderr=""
        )

        state = self.cups.get_job_state(42)
        self.assertEqual(state, "completed")

    @patch("subprocess.run")
    def test_get_job_state_failed_and_unknown(self, mock_run):
        # Failed state detection
        mock_run.return_value = MagicMock(
            returncode=0,
            stdout="Epson_L380-43 user 1024 Thu Oct 10 20:00:00 2026 aborted\n",
            stderr=""
        )
        self.assertEqual(self.cups.get_job_state(43), "failed")

        # Unknown state when job is not in history or active queue
        mock_run.return_value = MagicMock(returncode=0, stdout="", stderr="")
        self.assertEqual(self.cups.get_job_state(9999), "unknown")

    @patch("subprocess.run")
    def test_get_printer_status_idle(self, mock_run):
        mock_run.return_value = MagicMock(
            returncode=0,
            stdout="printer Epson_L380 is idle. enabled since Thu Oct 10 20:00:00 2026\n",
            stderr=""
        )

        status = self.cups.get_printer_status()
        self.assertTrue(status["is_available"])
        self.assertEqual(status["state"], "idle")
        self.assertIsNone(status["alert"])

    @patch("subprocess.run")
    def test_get_printer_status_out_of_paper(self, mock_run):
        mock_run.return_value = MagicMock(
            returncode=0,
            stdout="printer Epson_L380 is stopped. reason: out of paper (media-empty)\n",
            stderr=""
        )

        status = self.cups.get_printer_status()
        self.assertTrue(status["is_available"])
        self.assertEqual(status["state"], "error")
        self.assertEqual(status["alert"], "out_of_paper")

    @patch("subprocess.run")
    def test_get_printer_status_paper_jam(self, mock_run):
        mock_run.return_value = MagicMock(
            returncode=0,
            stdout="printer Epson_L380 is stopped. reason: paper jam in feeder (media-jam)\n",
            stderr=""
        )

        status = self.cups.get_printer_status()
        self.assertTrue(status["is_available"])
        self.assertEqual(status["state"], "error")
        self.assertEqual(status["alert"], "paper_jam")

    @patch("subprocess.run")
    def test_get_printer_status_scheduler_stopped(self, mock_run):
        mock_run.return_value = MagicMock(
            returncode=1,
            stdout="",
            stderr="lpstat: Scheduler is not running.\n"
        )

        status = self.cups.get_printer_status()
        self.assertFalse(status["is_available"])
        self.assertEqual(status["state"], "scheduler_stopped")
        self.assertEqual(status["alert"], "offline")

    @patch("subprocess.run")
    def test_cancel_cups_job(self, mock_run):
        mock_run.return_value = MagicMock(returncode=0, stdout="", stderr="")

        res = self.cups.cancel_cups_job(42)
        self.assertTrue(res)
        args = mock_run.call_args[0][0]
        self.assertEqual(args, ["cancel", "Epson_L380-42"])


if __name__ == "__main__":
    unittest.main()
