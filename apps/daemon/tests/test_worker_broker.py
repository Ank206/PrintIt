"""Tests for signed-URL blob broker integration in DaemonWorker."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import nacl.public
from printit_daemon.journal import PrintJournal
from printit_daemon.worker import DaemonWorker


class TestDaemonWorkerBroker(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.sk = nacl.public.PrivateKey.generate()
        self.worker = DaemonWorker(
            printer_id="11111111-2222-3333-4444-555555555555",
            private_key=self.sk,
            daemon_token="t" * 64,
            journal=PrintJournal(Path(self.tmp_dir.name) / "journal.db"),
            supabase_url="https://example.supabase.co",
            supabase_key="anon-key",
        )

    def tearDown(self):
        self.tmp_dir.cleanup()

    @patch("printit_daemon.worker.download_signed_url")
    @patch("printit_daemon.worker.invoke_edge_function")
    def test_download_job_files_uses_signed_url_broker(self, mock_invoke, mock_download):
        mock_invoke.return_value = {
            "success": True,
            "manifest_url": "https://signed.example/manifest",
            "file_urls": ["https://signed.example/file0", "https://signed.example/file1"],
        }
        mock_download.side_effect = [b"manifest_enc", b"file0_enc", b"file1_enc"]

        manifest_bytes, files_map = self.worker.download_job_files(
            supabase_client=None,
            manifest_storage_path="jobs/u/j/manifest.enc",
            file_storage_paths=["jobs/u/j/file_0.enc", "jobs/u/j/file_1.enc"],
            job_id="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        )

        self.assertEqual(manifest_bytes, b"manifest_enc")
        self.assertEqual(files_map, {0: b"file0_enc", 1: b"file1_enc"})
        mock_invoke.assert_called_once()
        self.assertEqual(mock_invoke.call_args[0][2], "daemon-job-blobs")
        self.assertEqual(mock_invoke.call_args[0][3]["action"], "sign_download")

    @patch("printit_daemon.worker.invoke_edge_function")
    def test_purge_job_blobs_calls_broker_purge(self, mock_invoke):
        mock_invoke.return_value = {"success": True, "purged_count": 2}
        ok = self.worker.purge_job_blobs(None, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
        self.assertTrue(ok)
        self.assertEqual(mock_invoke.call_args[0][3]["action"], "purge")

    def test_report_printer_event_passes_daemon_token(self):
        class FakeRpcResult:
            data = {"success": True}

        class FakeRpcCall:
            def execute(self_inner):
                return FakeRpcResult()

        class FakeClient:
            def __init__(self_inner):
                self_inner.calls = []

            def rpc(self_inner, name, params):
                self_inner.calls.append((name, params))
                return FakeRpcCall()

        client = FakeClient()
        ok = self.worker.report_printer_event(client, "paper_jam", "error", "Jam detected")
        self.assertTrue(ok)
        self.assertEqual(client.calls[0][0], "rpc_report_printer_event")
        self.assertEqual(client.calls[0][1]["p_daemon_token"], "t" * 64)


if __name__ == "__main__":
    unittest.main()
