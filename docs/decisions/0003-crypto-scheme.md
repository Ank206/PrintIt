# Decision Record 0003: Cryptography Scheme & E2EE Architecture

- **Status:** AGREED
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner

---

## Context
PrintIt requires end-to-end encryption so that:
1. Neither the database nor Supabase Storage ever hold unencrypted plaintext photos or documents.
2. Plaintext files are only decrypted directly inside `/dev/shm` (RAM) on the target Linux printer daemon machine.
3. Cryptographic primitives must prevent ciphertext tampering, file swapping, file dropping, or re-associating files with different jobs or printers (Security Case 3).

---

## Decision & Cryptographic Specification

### 1. Library Selection & Version Pinning
- **Web Client:** `libsodium-wrappers` (standard build, pinned version, not the heavy "sumo" build).
- **Printer Daemon:** `PyNaCl` (pinned version), wrapping libsodium in Python.
- Single small self-contained crypto module on each side with manifest schema as the single source of truth.
- **Cross-language test vectors:** CI must run bidirectional tests (encrypt in JS -> decrypt in Python; encrypt in Python -> decrypt in JS) with fixed keys, nonces, and AAD.

### 2. Cipher & Key Wrapping Protocol
- **Single Standard Cipher:** `crypto_aead_xchacha20poly1305_ietf` for all files and the manifest.
  - *Rationale:* Constant-time pure software execution in both WebAssembly and Python; 24-byte random nonces prevent nonce-reuse collisions.
  - *No AES-GCM:* Avoided due to browser WASM hardware-acceleration inconsistencies.
  - *No secretbox:* Avoided because `secretbox` lacks Additional Authenticated Data (AAD) support.
- **Job Key Wrapping:** `crypto_box_seal` (X25519 sealed box) wraps the ephemeral 32-byte symmetric job key using the printer's X25519 public key.
- **Binding AAD (Additional Authenticated Data):** Every encrypted file blob and the encrypted manifest must include `jobId` and `printerId` (plus file index) as AAD, mathematically preventing moving blobs between jobs or printers.

### 3. Join Code & Fingerprint Security
- **Format:** `[12 random chars] + [10 fingerprint chars]` (~22 characters total).
- **Fingerprint Length:** 10 characters (~50–60 bits of entropy) from the printer's public key hash (e.g. BLAKE2b/SHA-256). This makes brute-force key collision generation infeasible even with substantial compute.
- **Server Storage:** The server only ever receives and stores a slow hash (Argon2id/scrypt) of the random part. The client verifies the fingerprint locally against the returned public key and pins it.

### 4. Constraints & File Limits
- **File Cap:** Strict 25 MB cap per file to safeguard memory limits during one-shot in-RAM encryption/decryption.
- **Honest Security Limits:**
  - Sealed box guarantees **confidentiality**, not sender authenticity (sender authorization is verified via Supabase Auth + membership checks).
  - Protocol does not defend against a compromised client runtime/host.
