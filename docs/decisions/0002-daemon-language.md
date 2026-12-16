# Decision Record 0002: Printer Daemon Language

- **Status:** AGREED
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner

---

## Context
The printer daemon runs on a Linux laptop (and potentially a Raspberry Pi later), interfacing with:
1. CUPS for local printing (`lp`, `lpstat`).
2. An atomic SQLite journal stored on disk in WAL mode (`0600` permissions).
3. Supabase Realtime (WebSockets) via outbound HTTPS.
4. Cryptographic unwrapping and decryption into `/dev/shm` (RAM).
5. Image layout composition (1-on-1, 2-on-1, 3-on-1, 4-on-1 A4 layouts) and rendering to printable format.

---

## Options Considered

### Option 1: Python 3.11+ (Selected)
- **Pros:**
  - Pre-installed across virtually all Linux environments.
  - Native Linux integration: seamless `systemd` service packaging, native CUPS tools access, and built-in `sqlite3`.
  - Superior image processing with `Pillow` and PDF handling (`reportlab` / `pypdf`) for millimeter-accurate layout rendering.
  - Robust libsodium bindings (`PyNaCl`).
  - Clear, readable code easily maintained and debugged by AI agents and developers.
- **Cons:**
  - Requires a Python virtual environment (`venv`).
  - TypeScript types cannot be directly imported from the frontend (requires shared JSON schemas or schema tests).

### Option 2: Node.js / TypeScript
- **Pros:** Shared TypeScript types and Zod schemas between frontend and daemon.
- **Cons:** Requires Node runtime installed on the Linux laptop; image manipulation requires native libraries (`sharp` / libvips) that can be heavier to manage.

### Option 3: Go (Golang)
- **Pros:** Single static binary.
- **Cons:** PDF/image layout libraries in Go are less flexible than Python/Pillow; community Supabase SDK for Go is less mature.

---

## Decision
We chose **Option 1: Python 3.11+** for the daemon.

---

## Key Daemon Architectural Principles (Adopted)
1. **Daemon Identity:** Daemon authenticates using a scoped per-printer 256-bit `daemon_token` verified against `auth_token_hash` in PostgreSQL RPCs (updated in [DDR 0015](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0015-pairing-bridge-and-daemon-identity.md); Deno Edge Functions removed per [DDR 0019](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0019-remove-deno-edge-functions-and-web-push.md)). Tokens saved with `0600` permissions.
2. **Never expose service-role key:** Neither the frontend browser nor the daemon will ever have the Supabase service-role key.
3. **Realtime as a Hint:** WebSockets provide instant notification, but daemon will always maintain a periodic polling fallback (every 30–60s) and reconcile on reconnect to ensure no job is ever stranded.
4. **RAM Decryption:** Temporary files will only ever touch `/dev/shm` and be wiped immediately after submission to CUPS.
