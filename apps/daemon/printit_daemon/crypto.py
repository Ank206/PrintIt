"""
Cryptographic primitives for the PrintIt Linux Daemon.
Implements libsodium X25519 key generation, 80-bit BLAKE2b fingerprinting (RawEncoder),
Crockford base32 encoding & normalization, and permission-hardened key persistence.
"""

import os
import stat
import secrets
import base64
import hashlib
from pathlib import Path
from typing import Tuple, Dict

import nacl.public
import nacl.hash
import nacl.encoding

# Crockford Base32 alphabet: 32 unambiguous characters (excludes I, L, O, U)
CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
FINGERPRINT_DIGEST_BYTES = 10  # 80 bits
FINGERPRINT_LENGTH = 16  # 16 * 5 = 80 bits (exact packing, zero padding)
SECRET_PART_LENGTH = 12  # 12 * 5 = 60 bits
JOIN_CODE_LENGTH = SECRET_PART_LENGTH + FINGERPRINT_LENGTH  # 28 chars


def normalize_crockford(raw: str) -> str:
    """
    Normalizes Crockford Base32 input identically to @printit/shared and Edge Functions:
    - Strips hyphens and whitespace
    - Uppercases
    - Maps O -> 0, I -> 1, L -> 1
    """
    return (
        raw.replace("-", "")
        .replace(" ", "")
        .strip()
        .upper()
        .replace("O", "0")
        .replace("I", "1")
        .replace("L", "1")
    )


def encode_crockford_fixed(data: bytes, char_length: int) -> str:
    """Encodes an unsigned big-endian byte buffer into fixed-width Crockford Base32."""
    value = int.from_bytes(data, byteorder="big")
    chars = ["0"] * char_length
    for i in range(char_length - 1, -1, -1):
        chars[i] = CROCKFORD_ALPHABET[value & 31]
        value >>= 5
    return "".join(chars)


def encode_crockford_base32(data: bytes) -> str:
    """Encodes arbitrary bytes into Crockford Base32 string."""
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
    Computes a 16-character (80-bit) BLAKE2b fingerprint from a 32-byte X25519 public key.
    Uses RawEncoder (raw binary digest) packed big-endian into 16 Crockford Base32 characters.
    """
    if len(public_key_bytes) != 32:
        raise ValueError(f"Expected 32-byte X25519 public key, got {len(public_key_bytes)} bytes")
    digest = nacl.hash.blake2b(
        public_key_bytes,
        digest_size=FINGERPRINT_DIGEST_BYTES,
        encoder=nacl.encoding.RawEncoder,
    )
    return encode_crockford_fixed(digest, FINGERPRINT_LENGTH)


def format_fingerprint(fingerprint: str) -> str:
    """Formats 16-character fingerprint into readable groups: XXXX-XXXX-XXXX-XXXX."""
    clean = normalize_crockford(fingerprint)
    if len(clean) != FINGERPRINT_LENGTH:
        raise ValueError(f"Fingerprint must be {FINGERPRINT_LENGTH} characters, got {len(clean)}")
    return f"{clean[0:4]}-{clean[4:8]}-{clean[8:12]}-{clean[12:16]}"


def generate_user_code() -> Tuple[str, str]:
    """
    Generates an 8-character Crockford Base32 user code for the RFC 8628 pairing flow.
    Returns: (raw_code, formatted_code) e.g. ('K7QM2XPD', 'K7QM-2XPD')
    """
    raw = "".join(secrets.choice(CROCKFORD_ALPHABET) for _ in range(8))
    formatted = f"{raw[:4]}-{raw[4:8]}"
    return raw, formatted


def generate_device_code() -> Tuple[str, str]:
    """
    Generates a secret 256-bit device_code for the CLI and its SHA-256 hash for initial registration.
    Returns: (secret_device_code_hex, sha256_hash_hex)
    """
    secret_bytes = os.urandom(32)
    secret_hex = secret_bytes.hex()
    hash_hex = hashlib.sha256(secret_bytes).hexdigest()
    return secret_hex, hash_hex


def compute_join_code_hash(fingerprint: str, secret_part: str) -> str:
    """
    Legacy deterministic SHA-256 helper retained for offline checks.
    Production join verification uses server-side HMAC-SHA256 in Edge Functions.
    """
    clean_fp = normalize_crockford(fingerprint)[:FINGERPRINT_LENGTH]
    clean_sec = normalize_crockford(secret_part)[:SECRET_PART_LENGTH]
    content = f"{clean_fp}:{clean_sec}".encode("utf-8")
    return hashlib.sha256(content).hexdigest()


def generate_join_code(fingerprint: str) -> Dict[str, str]:
    """
    Generates a 28-character join code:
    12 uniformly random Crockford secret characters (60 bits) + 16 fingerprint characters (80 bits).
    """
    secret_part = "".join(secrets.choice(CROCKFORD_ALPHABET) for _ in range(SECRET_PART_LENGTH))
    fingerprint_clean = normalize_crockford(fingerprint)
    if len(fingerprint_clean) != FINGERPRINT_LENGTH:
        raise ValueError(f"Fingerprint must be {FINGERPRINT_LENGTH} characters, got {len(fingerprint_clean)}")

    raw_join_code = f"{secret_part}{fingerprint_clean}"
    formatted = (
        f"{raw_join_code[0:4]}-{raw_join_code[4:8]}-{raw_join_code[8:12]}-"
        f"{raw_join_code[12:16]}-{raw_join_code[16:20]}-{raw_join_code[20:24]}-{raw_join_code[24:28]}"
    )

    return {
        "raw": raw_join_code,
        "secret_part": secret_part,
        "fingerprint_part": fingerprint_clean,
        "formatted": formatted,
    }


def save_private_key(private_key: nacl.public.PrivateKey, key_file_path: Path) -> None:
    """
    Saves private key to disk atomically with strict permissions:
    Directory: 0700 (owner read/write/execute only).
    File: 0600 (owner read/write only, no umask race window).
    """
    key_dir = key_file_path.parent
    key_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(key_dir, stat.S_IRWXU)  # 0700

    raw_bytes = bytes(private_key)
    fd = os.open(
        key_file_path,
        os.O_WRONLY | os.O_CREAT | os.O_TRUNC,
        stat.S_IRUSR | stat.S_IWUSR,
    )
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw_bytes)
    finally:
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

    if file_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise PermissionError(
            f"Security Error: Key file {key_file_path} has loose permissions ({oct(file_mode)}). "
            "Permissions must be 0600 (owner read/write only)."
        )

    with open(key_file_path, "rb") as f:
        key_bytes = f.read()

    return nacl.public.PrivateKey(key_bytes)
