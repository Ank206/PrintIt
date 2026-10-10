"""
Cryptographic decryption and integrity verification for the PrintIt Linux Daemon.
Unwraps the symmetric job key via SealedBox and decrypts files/manifest
with XChaCha20-Poly1305 using Additional Authenticated Data (AAD).
"""

import json
import base64
import hashlib
from typing import Dict, Any, Tuple

import nacl.public
import nacl.bindings
from printit_daemon.constants import (
    XCHACHA20_NONCE_BYTES,
    build_manifest_aad,
    build_file_aad,
)


class IntegrityError(Exception):
    """Raised when cryptographic tag, AAD, or SHA-256 hash check fails."""
    pass


def unwrap_job_key(
    wrapped_job_key_base64: str,
    private_key: nacl.public.PrivateKey
) -> bytes:
    """
    Unwraps the 32-byte symmetric job key using X25519 SealedBox.
    """
    wrapped_bytes = base64.b64decode(wrapped_job_key_base64)
    unseal_box = nacl.public.SealedBox(private_key)
    try:
        job_key = unseal_box.decrypt(wrapped_bytes)
        if len(job_key) != 32:
            raise IntegrityError(f"Invalid unwrapped job key length: {len(job_key)}")
        return job_key
    except Exception as e:
        raise IntegrityError(f"Failed to unwrap job key: {str(e)}") from e


def decrypt_manifest(
    encrypted_manifest_bytes: bytes,
    job_key: bytes,
    job_id: str,
    printer_id: str
) -> Dict[str, Any]:
    """
    Decrypts the job manifest using XChaCha20-Poly1305 with Additional Authenticated Data.
    """
    if len(encrypted_manifest_bytes) < XCHACHA20_NONCE_BYTES + 16:
        raise IntegrityError("Encrypted manifest payload too short")

    nonce = encrypted_manifest_bytes[:XCHACHA20_NONCE_BYTES]
    ciphertext = encrypted_manifest_bytes[XCHACHA20_NONCE_BYTES:]
    aad = build_manifest_aad(job_id, printer_id)

    try:
        decrypted_bytes = nacl.bindings.crypto_aead_xchacha20poly1305_ietf_decrypt(
            ciphertext, aad, nonce, job_key
        )
        manifest = json.loads(decrypted_bytes.decode("utf-8"))
        return manifest
    except Exception as e:
        raise IntegrityError(f"Manifest decryption or AAD verification failed: {str(e)}") from e


def decrypt_file(
    encrypted_file_bytes: bytes,
    job_key: bytes,
    job_id: str,
    printer_id: str,
    file_index: int,
    expected_sha256_hex: str
) -> bytes:
    """
    Decrypts a single file blob into RAM, verifies AAD, and checks SHA-256 hash.
    """
    if len(encrypted_file_bytes) < XCHACHA20_NONCE_BYTES + 16:
        raise IntegrityError(f"Encrypted file {file_index} payload too short")

    nonce = encrypted_file_bytes[:XCHACHA20_NONCE_BYTES]
    ciphertext = encrypted_file_bytes[XCHACHA20_NONCE_BYTES:]
    aad = build_file_aad(job_id, printer_id, file_index)

    try:
        plain_bytes = nacl.bindings.crypto_aead_xchacha20poly1305_ietf_decrypt(
            ciphertext, aad, nonce, job_key
        )
    except Exception as e:
        raise IntegrityError(f"File {file_index} decryption or AAD verification failed: {str(e)}") from e

    # Verify SHA-256 integrity
    calculated_hash = hashlib.sha256(plain_bytes).hexdigest().lower()
    if calculated_hash != expected_sha256_hex.lower():
        raise IntegrityError(
            f"Integrity check failed for file {file_index}: expected {expected_sha256_hex}, got {calculated_hash}"
        )

    return plain_bytes
