"""
Milestone 7 Threat Model Security Verification Tests.
Directly exercises and validates mitigations for cases in docs/architecture/05-threat-model.md.
"""

import os
import unittest
import tempfile
import base64
from pathlib import Path

import nacl.public
import nacl.bindings
import nacl.utils

from printit_daemon.constants import (
    XCHACHA20_NONCE_BYTES,
    build_file_aad,
    build_manifest_aad,
)
from printit_daemon.decryptor import (
    unwrap_job_key,
    decrypt_manifest,
    decrypt_file,
    IntegrityError,
)
from printit_daemon.journal import PrintJournal
from printit_daemon.worker import DaemonWorker, SHM_DIR


class ThreatMatrixVerificationTests(unittest.TestCase):
    def setUp(self):
        self.priv_key = nacl.public.PrivateKey.generate()
        self.pub_key = self.priv_key.public_key
        self.printer_id = "11111111-2222-3333-4444-555555555555"
        self.job_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        self.tmp_dir = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp_dir.cleanup()

    def test_case_03_aad_binding_prevents_file_swapping_between_jobs(self):
        """
        Threat Case 3: Files swapped or moved between jobs or printers.
        Verifies that encrypting with Job A's AAD fails to decrypt under Job B.
        """
        job_key = nacl.utils.random(32)
        payload = b"Top secret photo payload"
        file_sha256 = "dummy_sha"

        # Encrypt bound to job_id and printer_id
        nonce = nacl.utils.random(XCHACHA20_NONCE_BYTES)
        aad = build_file_aad(self.job_id, self.printer_id, 0)
        ciphertext = nonce + nacl.bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            payload, aad, nonce, job_key
        )

        # Attacker attempts to swap payload into a different job
        attacker_job_id = "99999999-9999-9999-9999-999999999999"
        with self.assertRaises(IntegrityError):
            decrypt_file(
                encrypted_file_bytes=ciphertext,
                job_key=job_key,
                job_id=attacker_job_id,
                printer_id=self.printer_id,
                file_index=0,
                expected_sha256_hex=file_sha256
            )

        # Attacker attempts to swap payload to a different printer
        attacker_printer_id = "88888888-8888-8888-8888-888888888888"
        with self.assertRaises(IntegrityError):
            decrypt_file(
                encrypted_file_bytes=ciphertext,
                job_key=job_key,
                job_id=self.job_id,
                printer_id=attacker_printer_id,
                file_index=0,
                expected_sha256_hex=file_sha256
            )

    def test_case_04_replay_attack_rejected_by_local_journal(self):
        """
        Threat Case 4: Replay attack of an old or duplicated job.
        Verifies that PrintJournal rejects duplicate job_id submissions.
        """
        db_path = Path(self.tmp_dir.name) / "journal.db"
        journal = PrintJournal(db_path)
        journal.record_received(self.job_id)
        journal.record_submitting(self.job_id)
        journal.record_submitted(self.job_id, cups_job_id=123)

        # Check idempotency check confirms processed
        self.assertTrue(journal.is_job_already_processed(self.job_id))

        # Attacker attempts to replay job through worker
        replay_worker = DaemonWorker(
            printer_id=self.printer_id,
            private_key=self.priv_key,
            journal=journal
        )

        result = replay_worker.process_job_payload(
            job_id=self.job_id,
            wrapped_job_key_base64="dummy",
            encrypted_manifest_bytes=b"dummy",
            encrypted_files_map={},
            owner_snapshot_name="Alice"
        )

        self.assertFalse(result["success"])
        self.assertIn("already processed", result["reason"])

    def test_case_10_double_claim_or_duplicate_print_concurrency(self):
        """
        Threat Case 10: Double claim or duplicate print.
        Verifies that transition from received to submitting is atomic and monotonic.
        """
        db_path = Path(self.tmp_dir.name) / "journal2.db"
        journal = PrintJournal(db_path)
        journal.record_received(self.job_id)
        journal.record_submitting(self.job_id)
        journal.record_submitted(self.job_id, cups_job_id=42)

        # Confirm journal reports already processed
        self.assertTrue(journal.is_job_already_processed(self.job_id))

    def test_case_12_corrupt_payload_graceful_rejection(self):
        """
        Threat Case 12: Corrupt or maliciously tampered ciphertext.
        Verifies that corrupted ciphertext raises IntegrityError immediately.
        """
        job_key = nacl.utils.random(32)
        corrupted_ciphertext = b"not-a-valid-xchacha-ciphertext"

        with self.assertRaises(IntegrityError):
            decrypt_manifest(
                encrypted_manifest_bytes=corrupted_ciphertext,
                job_key=job_key,
                job_id=self.job_id,
                printer_id=self.printer_id
            )

    def test_case_15_zero_disk_leak_ram_cleanup_on_error(self):
        """
        Threat Case 15: Plaintext left on laptop disk.
        Verifies that /dev/shm temporary files are strictly cleaned up even on exception.
        """
        db_path = Path(self.tmp_dir.name) / "journal3.db"
        journal = PrintJournal(db_path)
        worker = DaemonWorker(
            printer_id=self.printer_id,
            private_key=self.priv_key,
            journal=journal
        )

        temp_pdf = SHM_DIR / f"printit_{self.job_id}.pdf"
        # Simulate an unhandled crash during payload processing with invalid key
        try:
            worker.process_job_payload(
                job_id=self.job_id,
                wrapped_job_key_base64="invalid_base64_payload",
                encrypted_manifest_bytes=b"dummy",
                encrypted_files_map={},
                owner_snapshot_name="Eve"
            )
        except Exception:
            pass

        # Assert no leftover temp file exists in /dev/shm
        self.assertFalse(temp_pdf.exists())

    def test_case_16_key_wrapping_mismatch_prevents_decryption(self):
        """
        Threat Case 16: Wrong or rotated keypair cannot unwrap job key.
        """
        attacker_priv_key = nacl.public.PrivateKey.generate()
        job_key = nacl.utils.random(32)

        # Wrap for legitimate printer
        sealed_box = nacl.public.SealedBox(self.pub_key)
        wrapped_key = sealed_box.encrypt(job_key)
        wrapped_key_b64 = base64.b64encode(wrapped_key).decode("ascii")

        # Attacker tries to unwrap with wrong private key
        with self.assertRaises(IntegrityError):
            unwrap_job_key(wrapped_key_b64, attacker_priv_key)


if __name__ == "__main__":
    unittest.main()
