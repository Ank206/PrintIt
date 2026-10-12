# Decision Record 0015: Pairing Bridge, Deterministic Join Code Hashing, and Daemon Identity

- **Status:** AGREED
- **Date:** 2026-10-12
- **Decided by:** Lead Engineer & Project Owner
- **Reference:** [AI_CONTEXT.md](file:///home/anush-kapoor/Documents/PrintIt/AI_CONTEXT.md), [DDR 0006](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0006-daemon-pairing-flow.md), [DDR 0007](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0007-printer-membership-flow.md)

---

## 1. Context
During initial deployment and testing, three critical gaps prevented the Linux printer daemon, Supabase database, and React frontend from linking:
1. **Missing Web Owner Pairing View:** The CLI setup script printed instructions directing the operator to `https://printit.app/pair` with an 8-character code, but the frontend only contained consumer print preview and a join code modal.
2. **Missing Network Calls in Daemon Setup:** `setup.py` generated pairing codes locally without invoking `rpc_start_pairing` or polling `rpc_poll_pairing`.
3. **Join Code Hash Discrepancy:** The database migration checked `WHERE join_code_hash = p_candidate_hash` via exact equality, but earlier specifications proposed salted Argon2id, which prevents direct SQL equality lookup.
4. **Daemon Authentication Mechanism:** `rpc_claim_next_job` required `auth.jwt() -> 'app_metadata' ->> 'role' = 'printer'`, but `rpc_confirm_pairing` did not provision or return daemon session credentials.

---

## 2. Decision & Architecture

### A. Deterministic Join Code Hashing
- The 22-character join code consists of 12 random base32 characters (`secret_part`) and 10 public key fingerprint characters (`fingerprint_part`).
- The database stores `join_code_hash = SHA256(fingerprint + ":" + secret_part)`.
- When a client enters a join code in the web app, `@printit/shared` computes `p_candidate_hash = SHA256(fingerprint + ":" + secret_part)` and submits it to `rpc_request_join_printer`.
- This enables constant-time, exact-string lookup in PostgreSQL while ensuring precomputed rainbow tables across printers are impossible because each hash is bound to the printer's unique public key fingerprint.

### B. End-to-End RFC 8628 Device Pairing Flow
1. **Daemon (`setup.py`):**
   - Generates X25519 keypair, 10-char BLAKE2b fingerprint, 8-char `user_code`, and 256-bit `device_code`.
   - Generates high-entropy 256-bit `daemon_token` and computes `daemon_token_hash = SHA256(daemon_token)`.
   - Calls `rpc_start_pairing(device_code_hash, user_code, public_key, fingerprint, printer_name, daemon_token_hash)`.
   - Displays 8-character pairing code and 10-character fingerprint in terminal.
   - Polls `rpc_poll_pairing(device_code_hash)` every 2 seconds.
2. **Owner Web App:**
   - Dedicated "Pair a Printer" modal in Header/Printers modal.
   - Owner enters 8-character `user_code`.
   - Web client calls `rpc_get_pairing_info(user_code)` to display printer model, queue name, and 10-character key fingerprint.
   - Owner verifies the fingerprint matches the terminal and taps "Approve Printer", invoking `rpc_approve_pairing(user_code)`.
3. **Operator Reverse Confirmation:**
   - CLI's polling loop receives approval and displays: `Approved by @username (Display Name). Accept pairing? [y/N]:`.
   - Upon operator confirmation `y`, CLI calls `rpc_confirm_pairing(device_code_hash, join_code_hash)`.
   - Database creates the active `printers` row, stores `auth_token_hash = daemon_token_hash`, and deletes the ephemeral pairing row.
   - CLI saves `printer_id`, `daemon_token`, and X25519 private key to `~/.config/printit/config.json` with `0600` permissions.

### C. Daemon Scoped Authentication
- `rpc_claim_next_job(p_daemon_token TEXT DEFAULT NULL)` and `rpc_report_printer_event` support dual authentication:
  1. Supabase Auth JWT with `app_metadata = { role: 'printer', printer_id: uuid }`, OR
  2. Direct token verification: `WHERE id = p_printer_id AND auth_token_hash = SHA256(p_daemon_token)`.
- This guarantees the daemon is strictly scoped to its own printer without requiring the owner's master password or Supabase service-role keys.
