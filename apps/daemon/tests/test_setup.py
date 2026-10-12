"""Unit tests for daemon setup workflow."""

import unittest
from printit_daemon.setup import run_setup


class TestDaemonSetup(unittest.TestCase):
    def test_setup_dry_run(self):
        result = run_setup(printer_choice="Epson_L380", dry_run=True)
        self.assertFalse(result.get("cancelled", False))
        self.assertEqual(result["printer_name"], "Epson_L380")
        self.assertTrue(len(result["public_key_base64"]) > 0)
        self.assertEqual(len(result["fingerprint"]), 10)
        self.assertEqual(len(result["formatted_fingerprint"]), 12)  # XXXX-XXXX-XX
        self.assertEqual(len(result["user_code"]), 9)  # XXXX-XXXX
        self.assertEqual(len(result["device_code_hash"]), 64)  # 32-byte sha256 hex
        self.assertTrue(len(result["join_code"]) > 20)
        self.assertEqual(len(result["daemon_token"]), 64)
        self.assertEqual(len(result["join_code_hash"]), 64)


if __name__ == "__main__":
    unittest.main()
