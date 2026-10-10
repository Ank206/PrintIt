# Decision Record 0007: Printer Access Control & Membership Model

- **Status:** AGREED
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner

---

## Context
We evaluated how users join a printer:
1. Join Code only (automatic membership).
2. Hybrid: Join Code + Owner Approval Queue.
3. Pre-configured email allowlist.

---

## Decision
We chose **Option 2: Hybrid (Join Code + Owner Approval Queue)**.

---

## Specification

### 1. Joining Flow
1. A user enters the valid join code in the web application (protected by Cloudflare Turnstile and rate limiting).
2. The server verifies the slow hash (Argon2id) of the random part and returns the printer's public key.
3. The client verifies the fingerprint locally against the code's fingerprint portion and pins the public key.
4. The server creates a membership record with status `pending_approval`.

### 2. Owner Approval
- The printer owner sees incoming requests in the printer management dashboard (displaying the applicant's `@username` and display name).
- The owner can click **Approve** or **Deny**.
- Once approved, status transitions to `active`, enabling the user to submit print jobs to that printer.

### 3. Removal & Revocation
- The owner can remove any active member at any time.
- If a member is removed:
  - Any of their currently `pending` or `claimed` jobs on that printer are immediately marked `cancelled`.
  - Membership is re-checked atomically by the database before a job can be claimed or printed.
- The owner can also rotate the printer join code at any time via `printit-daemon --new-code`.
