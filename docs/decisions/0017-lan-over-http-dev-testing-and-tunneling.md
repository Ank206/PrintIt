# Decision Record 0017: LAN-over-HTTP Development Testing, Cryptographic Hygiene, and HTTPS Tunneling

- **Status:** AGREED
- **Date:** 2026-10-13
- **Decided by:** Lead Engineer & Project Owner
- **Reference:** [AI_CONTEXT.md](file:///home/anush-kapoor/Documents/PrintIt/AI_CONTEXT.md), [DDR 0003](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0003-crypto-scheme.md), [DDR 0016](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0016-printer-selection-and-worker-dispatch.md)

---

## 1. Context & The Insecure Context Problem

During live hardware testing, the developer accesses the Vite dev server from a mobile phone connected to the local Wi-Fi network (e.g. `http://192.168.1.x:5173`).

Under the W3C Web Cryptography specification, browsers (iOS Safari, Android Chrome, desktop browsers) strictly classify any `http://` origin that is NOT `localhost` or `127.0.0.1` as an **Insecure Context** (`window.isSecureContext === false`). In this mode:
1. `crypto.randomUUID()` is explicitly disabled (`undefined`).
2. Service Workers (`navigator.serviceWorker`) are disabled, blocking PWA installation and offline caching.
3. Web Push (`PushManager`) and Notification permissions are blocked.
4. Clipboard API (`navigator.clipboard.writeText`) is blocked, preventing join-code copying.
5. WebCrypto Subtle (`crypto.subtle`) is disabled.

When tapping "Send to L380-Series" on a phone over HTTP, calling `crypto.randomUUID()` previously produced an unhandled `TypeError: crypto.randomUUID is not a function`.

---

## 2. Decision & Architecture

### A. Identifier Generation & Ban on `Math.random`
- **Identifier helper:** `safeRandomUUID()` is introduced solely for application-level IDs (job references, UI toast identifiers, slot keys).
- **Fallback hierarchy:**
  1. Use `crypto.randomUUID()` if available.
  2. Fall back to building an RFC 4122 v4 UUID from `crypto.getRandomValues()`. Browsers allow `crypto.getRandomValues()` in non-secure contexts because it provides raw CSPRNG bytes without WebCrypto APIs.
  3. If `crypto.getRandomValues()` is unavailable, **throw an explicit Error**.
- **Strict Prohibition of `Math.random`:** `Math.random` is strictly banned across the entire codebase via ESLint rule (`no-restricted-properties`) and automated test verification. Pseudo-random fallback is never permitted in security-critical software.
- **Key & Nonce Isolation:** All cryptographic symmetric keys, X25519 keypairs, and XChaCha20 nonces must **always** be generated via Libsodium WebAssembly's internal CSPRNG (`sodium.randombytes_buf`), never via UUID helpers.

### B. Visible Error Handling & Insecure Context Warning
1. **Silent Failure Elimination:**
   - Print job submission in `App.tsx` and `FinalPreviewModal` catches errors, logs to `console.error('[PrintIt Submission Error]:', err)`, renders an inline red error box inside the modal, and emits a visible toast notification.
2. **Insecure Context Notification:**
   - **Development mode:** Shows a non-blocking top warning banner:
     *"⚠️ Insecure context: Some features are unavailable (service worker, push, clipboard, crypto.subtle)."*
   - **Production builds (`import.meta.env.PROD`):** Renders a full-screen blocking overlay requiring the user to open the application over HTTPS.

### C. No Silent Feature Polyfills
The development team will **NOT** polyfill or paper over secure-context-only capabilities (service workers, push notifications, clipboard, camera). If a feature fails over HTTP during development, the failure must be visible so decisions can be made explicitly.

### D. SHA-256 Integrity & Join Code Resilience
- In non-secure contexts (`http://192.168.x.x`), `crypto.subtle` is undefined, causing `crypto.subtle.digest('SHA-256', ...)` to throw `TypeError: Cannot read properties of undefined (reading 'digest')`.
- A standalone, zero-dependency NIST FIPS 180-4 SHA-256 implementation (`pureSha256Hex`) was introduced into `@printit/shared/src/crypto/sha256.ts`.
- `computeSha256Hex` delegates to hardware-accelerated `crypto.subtle.digest` in secure HTTPS contexts and seamlessly falls back to `pureSha256Hex` when `crypto.subtle` is absent.
- This guarantees file integrity hashing (verified bit-for-bit by Python daemon `hashlib.sha256`) and printer join-code candidate hashing (`rpc_request_join_printer`) succeed deterministically in both HTTP LAN dev environments and production HTTPS tunnels.

---

## 3. Job ID Lifecycle & AAD Cryptographic Binding

### How It Works Today
1. **Client Generation:** The browser creates `jobId = safeRandomUUID()`.
2. **AAD Binding:** In `@printit/shared`, Libsodium encrypts the manifest with:
   $$\text{AAD}_{\text{manifest}} = \texttt{printit:v1:manifest:}\langle\text{jobId}\rangle\texttt{:}\langle\text{printerId}\rangle$$
   and each file with:
   $$\text{AAD}_{\text{file}} = \texttt{printit:v1:file:}\langle\text{jobId}\rangle\texttt{:}\langle\text{printerId}\rangle\texttt{:}\langle\text{fileIndex}\rangle$$
3. **Storage Upload:** Files are placed at `jobs/<userId>/<jobId>/manifest.enc` and `jobs/<userId>/<jobId>/file_<idx>.enc`.
4. **RPC Registration:** Browser calls `rpc_submit_print_job(p_manifest_storage_path, ...)`. In Postgres, `print_jobs.id` currently defaults to `gen_random_uuid()` (a secondary UUID).
5. **Daemon Resolution:** The Linux daemon extracts `crypto_job_id` from the path segment (`jobs/<userId>/<crypto_job_id>/manifest.enc`) and verifies AAD bit-for-bit against Libsodium ciphertext.

### Target Unification
To avoid dual UUIDs, `rpc_submit_print_job` will be updated with `p_job_id UUID DEFAULT NULL`, allowing Postgres to store the client's `jobId` directly as the table row primary key.

---

## 4. HTTPS Tunneling Analysis & Recommendation

Testing over plain HTTP on LAN is useful for quick sanity checks, but **HTTP-LAN results are not representative of production**. For authentic PWA testing, an HTTPS tunnel is strongly recommended.

| Solution | Setup | Secure Context | Interstitial Screen | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Cloudflare Tunnel (`cloudflared`)** | `cloudflared tunnel --url http://localhost:5173` | **Yes (HTTPS)** | **None** | **Recommended.** Completely free, no account needed for ad-hoc tunnels, valid TLS certificate, zero warning screens. |
| **ngrok** | `ngrok http 5173` | **Yes (HTTPS)** | Free tier shows interstitial warning | Fast and reliable, but free accounts require user to tap "Visit Site" on mobile on first load. |
| **Android ADB Reverse** | `adb reverse tcp:5173 tcp:5173` | **Yes (`http://localhost`)** | **None** | Mobile browser visits `http://localhost:5173` over USB cable. Chrome treats `localhost` as a Secure Context. Zero network lag. |
| **Vite SSL (`@vitejs/plugin-basic-ssl`)** | `vite --https` | **Yes (Self-Signed)** | Browser warns "Untrusted Cert" | Works offline on LAN, but requires accepting self-signed certificate warning on mobile. |
