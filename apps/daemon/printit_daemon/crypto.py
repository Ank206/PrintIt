"""
Cryptographic primitives for the PrintIt Linux Daemon.
Implements libsodium X25519 key generation, BLAKE2b fingerprinting,
Crockford base32 encoding, and permission-hardened key persistence.
"""

import os
import stat
import base64
import hashlib
from pathlib import Path
from typing import Tuple, Dict

import nacl.public
import nacl.hash

# Crockford Base32 alphabet: 32 unambiguous characters (excludes I, L, O, U)
CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def encode_crockford_base32(data: bytes) -> str:
    """Encodes arbitrary bytes into Crockford Base32 string."""
    # Convert bytes to a large integer
    value = int.from_bytes(data, byteorder="big")
    result = []
    while value > 0:
        value, remainder = divmod(value, 32)
        result.append(CROCKFORD_ALPHABET[remainder])
    return "".join(reversed(result)) if result else "0"


def generate_keypair() -> Tuple[nacl.public.PrivateKey, nacl.public.PublicKey, str]:
    """
    Generates a fresh X25519 keypair for the daemon.
    Returns: (private_key, public_key, public_key_base64)
    """
    sk = nacl.public.PrivateKey.generate()
    pk = sk.public_key
    pk_base64 = base64.b64encode(bytes(pk)).decode("ascii")
    return sk, pk, pk_base64


def compute_fingerprint(public_key_bytes: bytes) -> str:
    """
    Computes a 10-character BLAKE2b fingerprint from an X25519 public key.
    Provides ~50 bits of entropy, safe against brute-force collision attacks.
    """
    digest = nacl.hash.blake2b(public_key_bytes, digest_size=16)
    encoded = encode_crockford_base32(digest).upper()
    # Pad to ensure minimum length if needed
    if len(encoded) < 10:
        encoded = encoded.rjust(10, "0")
    return encoded[:10]


def format_fingerprint(fingerprint: str) -> str:
    """Formats 10-character fingerprint into readable groups: XXXX-XXXX-XX."""
    clean = fingerprint.replace("-", "").replace(" ", "").upper()
    if len(clean) != 10:
        raise ValueError(f"Fingerprint must be 10 characters, got {len(clean)}")
    return f"{clean[0:4]}-{clean[4:8]}-{clean[8:10]}"


def generate_user_code() -> Tuple[str, str]:
    """
    Generates an 8-character Crockford Base32 user code for the RFC 8628 pairing flow.
    Returns: (raw_code, formatted_code) e.g. ('K7QM2XPD', 'K7QM-2XPD')
    """
    random_bytes = os.urandom(5)  # 40 bits of entropy
    encoded = encode_crockford_base32(random_bytes).upper()
    if len(encoded) < 8:
        encoded = encoded.rjust(8, "0")
    raw = encoded[:8]
    formatted = f"{raw[:4]}-{raw[4:8]}"
    return raw, formatted


def generate_device_code() -> Tuple[str, str]:
    """
    Generates a secret 256-bit device_code for the CLI and its SHA-256 hash for the server.
    Returns: (secret_device_code_hex, sha256_hash_hex)
    """
    secret_bytes = os.urandom(32)
    secret_hex = secret_bytes.hex()
    hash_hex = hashlib.sha256(secret_bytes).hexdigest()
    return secret_hex, hash_hex


def compute_join_code_hash(fingerprint: str, secret_part: str) -> str:
    """
    Computes deterministic SHA-256 hash for join code verification against PostgreSQL printers.join_code_hash.
    Matches the TypeScript implementation in @printit/shared.
    """
    clean_fp = fingerprint.replace("-", "").upper()[:10]
    clean_sec = secret_part.replace("-", "").upper()[:12]
    content = f"{clean_fp}:{clean_sec}".encode("utf-8")
    return hashlib.sha256(content).hexdigest()


def generate_join_code(fingerprint: str) -> Dict[str, str]:
    """
    Generates a 22-character join code:
    12 random secret characters + 10 fingerprint characters.
    """
    random_bytes = os.urandom(8)  # ~64 bits
    encoded_secret = encode_crockford_base32(random_bytes).upper()
    if len(encoded_secret) < 12:
        encoded_secret = encoded_secret.rjust(12, "0")
    secret_part = encoded_secret[:12]
    fingerprint_clean = fingerprint.replace("-", "").upper()[:10]

    raw_join_code = f"{secret_part}{fingerprint_clean}"
    formatted = (
        f"{raw_join_code[0:4]}-{raw_join_code[4:8]}-{raw_join_code[8:12]}-"
        f"{raw_join_code[12:16]}-{raw_join_code[16:20]}-{raw_join_code[20:22]}"
    )
    join_code_hash = compute_join_code_hash(fingerprint_clean, secret_part)

    return {
        "raw": raw_join_code,
        "secret_part": secret_part,
        "fingerprint_part": fingerprint_clean,
        "formatted": formatted,
        "join_code_hash": join_code_hash,
    }


def save_private_key(private_key: nacl.public.PrivateKey, key_file_path: Path) -> None:
    """
    Saves private key to disk with strict permissions:
    Directory: 0700 (owner read/write/execute only).
    File: 0600 (owner read/write only).
    """
    key_dir = key_file_path.parent
    key_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(key_dir, stat.S_IRWXU)  # 0700

    # Write key bytes
    raw_bytes = bytes(private_key)
    with open(key_file_path, "wb") as f:
        f.write(raw_bytes)

    os.chmod(key_file_path, stat.S_IRUSR | stat.S_IWUSR)  # 0600


def load_private_key(key_file_path: Path) -> nacl.public.PrivateKey:
    """
    Loads private key from disk, strictly verifying permissions are not loose.
    Refuses to start if file permissions allow group or other access.
    """
    if not key_file_path.exists():
        raise FileNotFoundError(f"Key file does not exist: {key_file_path}")

    file_stat = os.stat(key_file_path)
    file_mode = stat.S_IMODE(file_stat.st_mode)

    # Check for loose permissions (group/world readable or writable)
    if file_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise PermissionError(
            f"Security Error: Key file {key_file_path} has loose permissions ({oct(file_mode)}). "
            "Permissions must be 0600 (owner read/write only)."
        )

    with open(key_file_path, "rb") as f:
        key_bytes = f.read()

    return nacl.public.PrivateKey(key_bytes)
