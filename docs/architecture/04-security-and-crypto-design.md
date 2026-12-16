# Architecture 04: Security & Cryptography Design

*Last updated: 2026-12-13*

## 1. Cryptographic Primitive Selection

| Purpose | Primitive / Algorithm | Implementation |
|---|---|---|
| Asymmetric Key Wrapping | **X25519** sealed box (`crypto_box_seal`) | `libsodium-wrappers` (browser) / `PyNaCl` (daemon) |
| Symmetric File & Manifest Encryption | **XChaCha20-Poly1305-IETF** (24-byte random nonce, 16-byte Poly1305 MAC) | `crypto_aead_xchacha20poly1305_ietf` |
| Key Fingerprint Generation | **BLAKE2b** truncated to 10 characters (Crockford base32) | Formatted as `XXXX-XXXX-XX` |
| Plaintext Integrity Verification | **SHA-256** | Web Crypto / Python `hashlib.sha256` |
| Join Code Server Hash | **SHA-256** (`SHA256(fingerprint + ":" + secret)`) | Client (`@printit/shared`) + PostgreSQL (`pgcrypto` / native `sha256`), per [DDR 0015](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0015-pairing-bridge-and-daemon-identity.md) |

---

## 2. Additional Authenticated Data (AAD) Construction

To mathematically prevent attackers or compromised storage systems from moving ciphertext blobs between jobs or reassigning them to different printers (Security Case 3), every AEAD encryption and decryption call binds contextual AAD:

- **For Manifest:** `AAD = "printit:v1:manifest:" || jobId || ":" || printerId`
- **For File Blob `i`:** `AAD = "printit:v1:file:" || jobId || ":" || printerId || ":" || i`

Any tampering or alteration of `jobId` or `printerId` causes AEAD authentication decryption to fail with a tag mismatch.

---

## 3. Encrypted Manifest Schema (`v1`)

The manifest is encrypted using the symmetric job key and contains all layout, crop, and file integrity data:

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
      "crop": {
        "x": 0.0,
        "y": 0.0,
        "width": 1.0,
        "height": 1.0,
        "rotation": 0,
        "zoom": 1.0
      }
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

## 4. Daemon Processing & In-RAM Verification Pipeline

```mermaid
graph TD
    A["Download Encrypted Blobs from Storage to /dev/shm"] --> B["Unwrap Job Key via X25519 Private Key in RAM"]
    B --> C["Decrypt Manifest with XChaCha20-Poly1305 + AAD"]
    C --> D{"Manifest Schema & AAD Valid?"}
    D -- No --> E["Abort: Log integrity failure, wipe /dev/shm, status: failed"]
    D -- Yes --> F["Decrypt File Blobs into /dev/shm with AAD"]
    F --> G{"Calculated SHA-256 == Manifest Hash?"}
    G -- No --> E
    G -- Yes --> H["Validate Image Dimensions & Sanity Checks"]
    H --> I["Compose Layout & Footer Margin Stamp in RAM"]
    I --> J["Pipe to CUPS (lp -d <printer> -t <jobId>)"]
    J --> K["Immediately overwrite & unlink files in /dev/shm"]
```

---

## 5. Storage & Spool Sanitation Policy
1. **Linux `/dev/shm`:** Plaintext exists only in tmpfs RAM.
2. **CUPS Configuration:**
   - In `/etc/cups/cupsd.conf`:
     ```
     PreserveJobFiles No
     PreserveJobHistory No
     ```
   - Prevents CUPS from leaving rasterized plaintext files in `/var/spool/cups/`.
3. **Cloud Storage API:** Automated immediate purge upon terminal state (`printed` or `cancelled`).
