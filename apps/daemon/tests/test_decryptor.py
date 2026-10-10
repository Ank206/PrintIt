"""Unit tests for daemon cryptographic decryptor and integrity verification."""

import json
import base64
import hashlib
import unittest
import nacl.public
import nacl.bindings
import nacl.utils

from printit_daemon.decryptor import (
    unwrap_job_key,
    decrypt_manifest,
    decrypt_file,
    IntegrityError,
)
from printit_daemon.constants import (
    XCHACHA20_NONCE_BYTES,
    build_manifest_aad,
    build_file_aad,
)


class TestDaemonDecryptor(unittest.TestCase):
    def setUp(self):
        self.sk = nacl.public.PrivateKey.generate()
        self.pk = self.sk.public_key
        self.job_id = "job-uuid-1234"
        self.printer_id = "printer-uuid-5678"

    def test_unwrap_and_decrypt_pipeline(self):
        # 1. Symmetric job key
        job_key = nacl.utils.random(32)

        # 2. Wrap job key with sealed box
        sealed_box = nacl.public.SealedBox(self.pk)
        wrapped_key = sealed_box.encrypt(job_key)
        wrapped_key_b64 = base64.b64encode(wrapped_key).decode("ascii")

        # Unwrap
        unwrapped = unwrap_job_key(wrapped_key_b64, self.sk)
        self.assertEqual(unwrapped, job_key)

        # 3. Encrypt and decrypt manifest
        manifest_data = {
            "schemaVersion": 1,
            "options": {"layout": "4-on-1", "copies": 1, "color": True, "includeNameStamp": True},
            "slots": [],
            "files": []
        }
        manifest_json_bytes = json.dumps(manifest_data).encode("utf-8")
        manifest_nonce = nacl.utils.random(XCHACHA20_NONCE_BYTES)
        manifest_aad = build_manifest_aad(self.job_id, self.printer_id)
        manifest_cipher = nacl.bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            manifest_json_bytes, manifest_aad, manifest_nonce, job_key
        )
        combined_manifest = manifest_nonce + manifest_cipher

        decrypted_manifest = decrypt_manifest(combined_manifest, job_key, self.job_id, self.printer_id)
        self.assertEqual(decrypted_manifest["options"]["layout"], "4-on-1")

        # 4. Encrypt and decrypt file with hash verification
        file_bytes = b"Sample Image Bytes for Photo Slot"
        file_hash = hashlib.sha256(file_bytes).hexdigest()
        file_nonce = nacl.utils.random(XCHACHA20_NONCE_BYTES)
        file_aad = build_file_aad(self.job_id, self.printer_id, 0)
        file_cipher = nacl.bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            file_bytes, file_aad, file_nonce, job_key
        )
        combined_file = file_nonce + file_cipher

        decrypted_file = decrypt_file(combined_file, job_key, self.job_id, self.printer_id, 0, file_hash)
        self.assertEqual(decrypted_file, file_bytes)

    def test_aad_mismatch_rejection(self):
        job_key = nacl.utils.random(32)
        file_bytes = b"Document Content"
        file_hash = hashlib.sha256(file_bytes).hexdigest()
        file_nonce = nacl.utils.random(XCHACHA20_NONCE_BYTES)
        file_aad = build_file_aad(self.job_id, self.printer_id, 0)
        file_cipher = nacl.bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            file_bytes, file_aad, file_nonce, job_key
        )
        combined_file = file_nonce + file_cipher

        # Attempt decryption with wrong job_id (AAD mismatch)
        with self.assertRaises(IntegrityError):
            decrypt_file(combined_file, job_key, "wrong-job-id", self.printer_id, 0, file_hash)

    def test_sha256_mismatch_rejection(self):
        job_key = nacl.utils.random(32)
        file_bytes = b"Document Content"
        wrong_hash = "0000000000000000000000000000000000000000000000000000000000000000"
        file_nonce = nacl.utils.random(XCHACHA20_NONCE_BYTES)
        file_aad = build_file_aad(self.job_id, self.printer_id, 0)
        file_cipher = nacl.bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            file_bytes, file_aad, file_nonce, job_key
        )
        combined_file = file_nonce + file_cipher

        with self.assertRaises(IntegrityError):
            decrypt_file(combined_file, job_key, self.job_id, self.printer_id, 0, wrong_hash)


if __name__ == "__main__":
    unittest.main()
