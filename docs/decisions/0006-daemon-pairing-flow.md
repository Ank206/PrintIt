# Decision Record 0006: Hardened Device Pairing Flow (Option B)

- **Status:** AGREED
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner

---

## Context
When an operator sets up a new printer daemon on a Linux laptop (`printit-daemon --setup`), the daemon must securely link to the owner's Supabase web account. The flow must protect against guessing, spoofing, credential theft, and unauthorized claiming of daemons.

---

## Decision
We adopted **Hardened Device Flow (RFC 8628 inspired)** with a two-code protocol and interactive reverse-confirmation.

---

## Protocol Specification

### 1. Two-Code Architecture
1. **`device_code` (Secret, held only by CLI):**
   - High-entropy random secret (256-bit).
   - Never shown to the user and never typed into the browser.
   - The CLI uses this secret to poll the pairing endpoint for approval.
   - Single-use: once scoped credentials are exchanged, the `device_code` is permanently deleted.
2. **`user_code` (Public, typed by Owner on Web):**
   - 8 characters from an unambiguous alphabet (Crockford base32, e.g. `K7QM-2XPD`, ~40 bits of entropy).
   - Valid for exactly 10 minutes.
   - Single-use.

### 2. Abuse Mitigation & Rate Limiting
- **Unauthenticated endpoint protection:** The initial `start_pairing` endpoint is rate-limited per IP with Cloudflare Turnstile bot verification.
- **Pending cap:** Global and per-IP caps on pending unverified pairing requests.
- **Brute-force protection:** Maximum 3 incorrect `user_code` attempts per user account and per IP before the pairing session is revoked.
- **TTL cleanup:** Expired pairing sessions are purged automatically by `pg_cron`.

### 3. Verification & Reverse Confirmation
1. **Full 10-Character Fingerprint:** 
   - Shown in formatted chunks (e.g., `ABCD-EFGH-JK`) on both the CLI and web interface.
   - The UI instructs the owner to verify all 10 characters match before clicking approve.
2. **Local Operator Reverse Confirmation:**
   - After the owner approves on the web, the CLI's polling call receives the approving user's `@username` and display name.
   - The CLI prompts the local terminal operator:
     ```
     Approved by @asha_k (Asha Kapoor). Accept pairing? [y/N]:
     ```
   - Only when the local operator explicitly confirms `y` does the daemon send its final confirmation to activate the printer record and retrieve scoped credentials.
   - This ensures an attacker guessing a code can never hijack a daemon without physical terminal consent.

### 4. Scoped Daemon Identity
- Daemon receives a dedicated Supabase user session with custom `app_metadata` (`printer_id: uuid`, `role: 'printer'`).
- The owner's master password, tokens, or service-role keys are never transmitted to or stored on the printer laptop.
- Daemon credentials are saved to disk with strict `0600` permissions in a `0700` directory.
