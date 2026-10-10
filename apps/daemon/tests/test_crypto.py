"""Unit tests for daemon cryptographic primitives and key persistence."""

import os
import stat
import tempfile
import unittest
from pathlib import Path

from printit_daemon.crypto import (
    generate_keypair,
    compute_fingerprint,
    format_fingerprint,
    generate_user_code,
    generate_device_code,
    generate_join_code,
    save_private_key,
    load_private_key,
    CROCKFORD_ALPHABET,
)


class TestDaemonCrypto(unittest.TestCase):
    def test_keypair_generation(self):
        sk, pk, pk_base64 = generate_keypair()
        self.assertEqual(len(bytes(sk)), 32)
        self.assertEqual(len(bytes(pk)), 32)
        self.assertTrue(len(pk_base64) > 0)

    def test_fingerprint_generation_and_format(self):
        sk, pk, _ = generate_keypair()
        fp = compute_fingerprint(bytes(pk))
        self.assertEqual(len(fp), 10)
        for char in fp:
            self.assertIn(char, CROCKFORD_ALPHABET)

        formatted = format_fingerprint(fp)
        self.assertEqual(len(formatted), 12)  # 10 chars + 2 dashes
        self.assertEqual(formatted[4], "-")
        self.assertEqual(formatted[9], "-")

    def test_user_code_generation(self):
        raw, formatted = generate_user_code()
        self.assertEqual(len(raw), 8)
        self.assertEqual(len(formatted), 9)
        self.assertEqual(formatted[4], "-")
        for char in raw:
            self.assertIn(char, CROCKFORD_ALPHABET)

    def test_device_code_generation(self):
        secret_hex, hash_hex = generate_device_code()
        self.assertEqual(len(secret_hex), 64)  # 32 bytes = 64 hex
        self.assertEqual(len(hash_hex), 64)

    def test_join_code_generation(self):
        fingerprint = "ABCDEF1234"
        res = generate_join_code(fingerprint)
        self.assertEqual(len(res["raw"]), 22)
        self.assertEqual(len(res["secret_part"]), 12)
        self.assertEqual(res["fingerprint_part"], fingerprint)
        self.assertEqual(res["raw"][:12], res["secret_part"])
        self.assertEqual(res["raw"][12:], fingerprint)

    def test_save_and_load_private_key_permissions(self):
        sk, _, _ = generate_keypair()
        with tempfile.TemporaryDirectory() as tmp_dir:
            key_path = Path(tmp_dir) / "keys" / "printer.key"
            save_private_key(sk, key_path)

            # Check file permissions are 0600
            file_mode = stat.S_IMODE(os.stat(key_path).st_mode)
            self.assertEqual(file_mode, stat.S_IRUSR | stat.S_IWUSR)

            # Check directory permissions are 0700
            dir_mode = stat.S_IMODE(os.stat(key_path.parent).st_mode)
            self.assertEqual(dir_mode, stat.S_IRWXU)

            # Load key
            loaded_sk = load_private_key(key_path)
            self.assertEqual(bytes(loaded_sk), bytes(sk))

            # Security test: loose permissions must be rejected
            os.chmod(key_path, stat.S_IRUSR | stat.S_IWUSR | stat.S_IROTH)  # 0604
            with self.assertRaises(PermissionError):
                load_private_key(key_path)


if __name__ == "__main__":
    unittest.main()
