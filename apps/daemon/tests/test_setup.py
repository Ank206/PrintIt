"""Unit tests for daemon setup and join-code rotation workflows."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from printit_daemon.setup import run_setup, rotate_join_code, save_daemon_config


class TestDaemonSetup(unittest.TestCase):
    def test_setup_dry_run(self):
        result = run_setup(printer_choice="Epson_L380", dry_run=True)
        self.assertFalse(result.get("cancelled", False))
        self.assertEqual(result["printer_name"], "Epson_L380")
        self.assertTrue(len(result["public_key_base64"]) > 0)
        self.assertEqual(len(result["fingerprint"]), 16)
        self.assertEqual(len(result["formatted_fingerprint"]), 19)  # XXXX-XXXX-XXXX-XXXX
        self.assertEqual(len(result["user_code"]), 9)  # XXXX-XXXX
        self.assertEqual(len(result["device_code_hash"]), 64)  # 32-byte sha256 hex
        self.assertEqual(len(result["join_code"]), 34)  # 28 chars + 6 dashes
        self.assertEqual(len(result["daemon_token"]), 64)

    @patch("printit_daemon.setup.invoke_edge_function")
    def test_rotate_join_code_preserves_fingerprint(self, mock_invoke):
        mock_invoke.return_value = {"success": True, "pepper_version": 1}

        with tempfile.TemporaryDirectory() as tmp_dir:
            cfg_path = Path(tmp_dir) / "config.json"
            fingerprint = "VHWK9YCJ9ENZT5G8"
            save_daemon_config(
                {
                    "printer_id": "11111111-2222-3333-4444-555555555555",
                    "printer_name": "Epson_L380",
                    "fingerprint": fingerprint,
                    "daemon_token": "a" * 64,
                    "join_code": "AAAA-BBBB-CCCC-VHWK-9YCJ-9ENZ-T5G8",
                },
                cfg_path,
            )

            res = rotate_join_code(
                supabase_url="https://example.supabase.co",
                supabase_key="anon-key",
                config_path=cfg_path,
            )
            self.assertTrue(res["success"])
            mock_invoke.assert_called_once()
            fn_name = mock_invoke.call_args[0][2]
            payload = mock_invoke.call_args[0][3]
            self.assertEqual(fn_name, "rotate-join-code")
            self.assertEqual(len(payload["new_secret_12"]), 12)

            with open(cfg_path, "r", encoding="utf-8") as f:
                updated_cfg = json.load(f)
            self.assertTrue(updated_cfg["join_code"].endswith("VHWK-9YCJ-9ENZ-T5G8"))
            self.assertNotEqual(updated_cfg["join_code"], "AAAA-BBBB-CCCC-VHWK-9YCJ-9ENZ-T5G8")


if __name__ == "__main__":
    unittest.main()
