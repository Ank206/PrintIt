# Architecture 04: Security & Cryptography Design

*Last updated: 2026-12-19*

## 1. Cryptographic Primitive Selection

| Purpose | Primitive / Algorithm | Implementation |
|---|---|---|
| Asymmetric Key Wrapping | **X25519** sealed box (`crypto_box_seal`) | `libsodium-wrappers` (browser) / `PyNaCl` (daemon) |
| Symmetric File & Manifest Encryption | **XChaCha20-Poly1305-IETF** (24-byte random nonce, 16-byte Poly1305 MAC) | `crypto_aead_xchacha20poly1305_ietf` |
| Key Fingerprint Generation | **BLAKE2b** (`RawEncoder`, `digest_size=10`, 80 bits) | 16 Crockford Base32 chars formatted as `XXXX-XXXX-XXXX-XXXX` |
| Join Code Format | 12 random secret chars (60 bits) + 16 fingerprint chars (80 bits) | 28 Crockford Base32 chars (`O->0`, `I/L->1` typo-normalized) |
| Plaintext Integrity Verification | **SHA-256** | `crypto.subtle` / `pureSha256Hex` + Python `hashlib.sha256` |
| Join Code Server Verification | **HMAC-SHA256** (`HMAC(JOIN_CODE_PEPPER, UPPER(secret_12))`) | Deno Edge Functions (`confirm-pairing`, `join-printer`, `rotate-join-code`) |
| Daemon Authentication | 256-bit `daemon_token` hashed with **SHA-256**, verified in constant time | `printer_secrets.auth_token_hash` |

---

## 2. Additional Authenticated Data (AAD) Construction

To mathematically prevent attackers or compromised storage systems from moving ciphertext blobs between jobs or reassigning them to different printers (Threat Case 3), every AEAD encryption and decryption call binds contextual AAD:

- **For Manifest:** `AAD = "printit:v1:manifest:" || jobId || ":" || printerId`
- **For File Blob `i`:** `AAD = "printit:v1:file:" || jobId || ":" || printerId || ":" || i`

Any tampering or alteration of `jobId` or `printerId` causes AEAD decryption to fail with a tag mismatch.

---

## 3. Per-Device Key Pinning (`keyPinning.ts`)

1. At join time, the browser extracts the 16-char fingerprint from the 28-char join code (`saveExpectedFingerprint`), calls `join-printer`, and immediately verifies `computePublicKeyFingerprintFromBase64(public_key)` against the expected fingerprint.
2. If the fingerprint mismatches, the browser automatically deletes its `pending_approval` membership row (`withdrawJoinRequest`) and aborts.
3. On delayed owner approval or before every job encryption (`submitRealPrintJob`), `verifyPrinterKeyForDevice()` re-verifies the server-supplied `public_key` and `key_fingerprint` against the browser's `localStorage` pin (`printit-pinned-printer-keys-v1`). Unpinned new browsers must manually verify the 16-char fingerprint or 28-char join code before encrypting.

---

## 4. Encrypted Manifest Schema (`v1`)

```json
{
  "schemaVersion": 1,
  "jobId": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  "printerId": "8b5f3a02-1234-4567-89ab-cdef01234567",
  "timestamp": 1773229600,
  "options": {
    "layout": "4-on-1",
    "copies": 1,
    "color": true,
    "quality": "normal",
    "includeNameStamp": true
  },
  "slots": [
    {
      "slotIndex": 0,
      "fileIndex": 0,
      "crop": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0, "rotation": 0, "zoom": 1.0 }
    }
  ],
  "files": [
    {
      "fileIndex": 0,
      "originalName": "vacation.jpg",
      "mimeType": "image/jpeg",
      "cipherSizeBytes": 458920,
      "plainSizeBytes": 458880,
      "sha256Hex": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    }
  ]
}
```

---

## 5. Daemon Processing & In-RAM Verification Pipeline

```mermaid
graph TD
    A["Request 60s Signed URLs from daemon-job-blobs"] --> B["Download Ciphertexts into RAM"]
    B --> C["Unwrap Job Key via X25519 Private Key (0600) in RAM"]
    C --> D["Decrypt Manifest with XChaCha20-Poly1305 + AAD"]
    D --> E{"Manifest Schema & AAD Valid?"}
    E -- No --> F["Abort: Wipe /dev/shm, mark failed, purge blobs"]
    E -- Yes --> G["Decrypt File Blobs in RAM with AAD"]
    G --> H{"Calculated SHA-256 == Manifest Hash?"}
    H -- No --> F
    H -- Yes --> I["Compose A4 Layout & Footer Margin Stamp in RAM"]
    I --> J["Write temporarily to /dev/shm & spool via CUPS lp"]
    J --> K["Unlink /dev/shm PDF in finally & purge storage blobs"]
```

---

## 6. Storage, Spool & Host Hardening Boundaries
1. **Linux Host Keys:** `save_private_key()` and `save_daemon_config()` create files atomically via `os.open(..., 0o600)` inside a `0700` directory; `worker.py` enforces `load_private_key()` on startup.
2. **Daemon Staging (`/dev/shm`):** The daemon decrypts into memory, writes the composed PDF only to `/dev/shm/printit_<jobId>.pdf`, and unlinks it in `finally:`. Note that `/dev/shm` (`tmpfs`) and Python heap buffers remain swappable by the Linux kernel under memory pressure unless swap is disabled (`swapoff`) or encrypted (LUKS).
3. **CUPS Spool Reality (`/var/spool/cups`):** Submitting via `lp` hands a copy of the composed PDF to `cupsd` under `/var/spool/cups/`. Modern CUPS defaults to `PreserveJobFiles 86400` (**24-hour disk retention after printing**), and even with `PreserveJobFiles No`, CUPS writes the queued file to `/var/spool/cups/` until printing completes unless `/var/spool/cups` itself is mounted on `tmpfs`/`ramfs`. PrintIt runs unprivileged, never asks for `sudo`, and never edits system CUPS files—instead, `python3 -m printit_daemon.setup` prints a read-only advisory explaining `PreserveJobFiles No` and its system-wide tradeoff so operators can configure `/etc/cups/cupsd.conf` themselves (alongside full-disk + swap encryption / `swapoff` and optional `tmpfs` on `/var/spool/cups`).
4. **Cloud Storage (`print-job-vault`):** Private bucket with `INSERT`-only policy for `authenticated` (`upsert: false`, `jobs/<auth.uid()>/...`). Immediate blob purge on terminal state (`printed`, `failed`, `cancelled`) via `daemon-job-blobs` / `cancel-print-job`.
