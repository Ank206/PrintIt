"""
Shared constants for the PrintIt Linux Daemon.
Mirrors @printit/shared definitions for layout geometry, AAD formatting, and cryptography.
"""

from typing import Dict, Any

# Cryptographic constants
CRYPTO_CIPHER = "XChaCha20-Poly1305-IETF"
SYMMETRIC_KEY_BYTES = 32
X25519_PUBLIC_KEY_BYTES = 32
X25519_SECRET_KEY_BYTES = 32
XCHACHA20_NONCE_BYTES = 24
FINGERPRINT_LENGTH = 10
MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024  # 25 MB


def build_manifest_aad(job_id: str, printer_id: str) -> bytes:
    """Builds deterministic AAD bytes for the encrypted manifest."""
    return f"printit:v1:manifest:{job_id}:{printer_id}".encode("utf-8")


def build_file_aad(job_id: str, printer_id: str, file_index: int) -> bytes:
    """Builds deterministic AAD bytes for an encrypted file blob."""
    return f"printit:v1:file:{job_id}:{printer_id}:{file_index}".encode("utf-8")


# A4 Page Dimensions in Millimeters
A4_PAGE = {
    "width_mm": 210.0,
    "height_mm": 297.0,
    "margin_top_mm": 10.0,
    "margin_bottom_mm": 16.0,
    "margin_left_mm": 10.0,
    "margin_right_mm": 10.0,
}

DEFAULT_NAME_STAMP = {
    "x_mm": 10.0,
    "y_mm": 288.0,
    "width_mm": 190.0,
    "height_mm": 5.0,
    "font_size_pt": 8.5,
}

GAP_MM = 6.0
PRINTABLE_WIDTH_MM = A4_PAGE["width_mm"] - A4_PAGE["margin_left_mm"] - A4_PAGE["margin_right_mm"]  # 190.0 mm
PRINTABLE_HEIGHT_MM = A4_PAGE["height_mm"] - A4_PAGE["margin_top_mm"] - A4_PAGE["margin_bottom_mm"]  # 271.0 mm
HALF_WIDTH_MM = (PRINTABLE_WIDTH_MM - GAP_MM) / 2.0  # 92.0 mm
HALF_HEIGHT_MM = (PRINTABLE_HEIGHT_MM - GAP_MM) / 2.0  # 132.5 mm

LAYOUTS: Dict[str, Any] = {
    "1-on-1": {
        "layout": "1-on-1",
        "name": "1 on 1 (Full Sheet)",
        "slot_count": 1,
        "slots": [
            {
                "slot_index": 0,
                "x_mm": A4_PAGE["margin_left_mm"],
                "y_mm": A4_PAGE["margin_top_mm"],
                "width_mm": PRINTABLE_WIDTH_MM,
                "height_mm": PRINTABLE_HEIGHT_MM,
            }
        ],
    },
    "2-on-1": {
        "layout": "2-on-1",
        "name": "2 on 1 (Stacked)",
        "slot_count": 2,
        "slots": [
            {
                "slot_index": 0,
                "x_mm": A4_PAGE["margin_left_mm"],
                "y_mm": A4_PAGE["margin_top_mm"],
                "width_mm": PRINTABLE_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
            {
                "slot_index": 1,
                "x_mm": A4_PAGE["margin_left_mm"],
                "y_mm": A4_PAGE["margin_top_mm"] + HALF_HEIGHT_MM + GAP_MM,
                "width_mm": PRINTABLE_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
        ],
    },
    "3-on-1": {
        "layout": "3-on-1",
        "name": "3 on 1 (Wireframe Split)",
        "slot_count": 3,
        "slots": [
            {
                "slot_index": 0,
                "x_mm": A4_PAGE["margin_left_mm"],
                "y_mm": A4_PAGE["margin_top_mm"],
                "width_mm": HALF_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
            {
                "slot_index": 1,
                "x_mm": A4_PAGE["margin_left_mm"] + HALF_WIDTH_MM + GAP_MM,
                "y_mm": A4_PAGE["margin_top_mm"],
                "width_mm": HALF_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
            {
                "slot_index": 2,
                "x_mm": A4_PAGE["margin_left_mm"],
                "y_mm": A4_PAGE["margin_top_mm"] + HALF_HEIGHT_MM + GAP_MM,
                "width_mm": PRINTABLE_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
        ],
    },
    "4-on-1": {
        "layout": "4-on-1",
        "name": "4 on 1 (2x2 Grid)",
        "slot_count": 4,
        "slots": [
            {
                "slot_index": 0,
                "x_mm": A4_PAGE["margin_left_mm"],
                "y_mm": A4_PAGE["margin_top_mm"],
                "width_mm": HALF_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
            {
                "slot_index": 1,
                "x_mm": A4_PAGE["margin_left_mm"] + HALF_WIDTH_MM + GAP_MM,
                "y_mm": A4_PAGE["margin_top_mm"],
                "width_mm": HALF_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
            {
                "slot_index": 2,
                "x_mm": A4_PAGE["margin_left_mm"],
                "y_mm": A4_PAGE["margin_top_mm"] + HALF_HEIGHT_MM + GAP_MM,
                "width_mm": HALF_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
            {
                "slot_index": 3,
                "x_mm": A4_PAGE["margin_left_mm"] + HALF_WIDTH_MM + GAP_MM,
                "y_mm": A4_PAGE["margin_top_mm"] + HALF_HEIGHT_MM + GAP_MM,
                "width_mm": HALF_WIDTH_MM,
                "height_mm": HALF_HEIGHT_MM,
            },
        ],
    },
}
