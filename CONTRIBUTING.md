# Contributing to PrintIt

Thank you for your interest in contributing to **PrintIt**! This guide covers how to set up the repository, follow our architectural and security standards, and submit pull requests.

---

## 1. Before You Start

1. Read [README.md](README.md) and [AI_CONTEXT.md](AI_CONTEXT.md) for the system overview.
2. Review existing Design Decision Records in [`docs/decisions/`](docs/decisions/) before proposing architectural changes.
3. For non-trivial design, security, or protocol changes, open an issue or include a new numbered Design Decision Record in `docs/decisions/` alongside your PR.

---

## 2. Security & Privacy Rules (Non-Negotiable)

PrintIt is an end-to-end encrypted system. All contributions must preserve these invariants:

* **No plaintext content or keys in the cloud:** Never upload unencrypted document/image contents, original filenames, layout/crop configs, or symmetric job keys to Supabase Storage or PostgreSQL. Non-content operational metadata (printer/user IDs, snapshot names, cipher byte sizes, file counts, status, and timestamps) is intentionally stored in `print_jobs` — do not add sensitive or content-derived fields to unencrypted columns.
* **No secrets in client or daemon:** Never expose `SUPABASE_SERVICE_ROLE_KEY`, `JOIN_CODE_PEPPER`, or `.env` credentials in `apps/web/`, `apps/daemon/`, or committed config files.
* **Daemon host hygiene:** Keep decrypted payloads in memory / `/dev/shm` and ensure temp files are unlinked in `finally:` blocks. Do not invoke `sudo` or modify system files (`/etc/cups/`) from daemon code.
* **Strict RLS & privileges:** Do not grant `anon` table access or broad `authenticated` write privileges on `print_jobs` / `printer_members` / `printer_secrets`. Update [`supabase/tests/test_anon_lockdown_and_rls.sql`](supabase/tests/test_anon_lockdown_and_rls.sql) and [`packages/shared/test/securityLockdown.test.ts`](packages/shared/test/securityLockdown.test.ts) when changing database policies or auth flows.
* **Crypto parity:** Any change to AAD formats, manifest schemas, fingerprints, or Crockford Base32 normalization must stay identical across `@printit/shared`, `apps/daemon`, and `supabase/functions/_shared/security.ts`, and pass cross-language tests.

---

## 3. Local Development Setup

### Prerequisites
* **Node.js 22.x** (`npm` 10+)
* **Python 3.11 – 3.13**
* **CUPS** (`cups`, `cups-client`) on Linux if testing physical/virtual printing (unit tests run without hardware)

### Install Dependencies
```bash
npm install
cd apps/daemon
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cd ../..
```

---

## 4. Required Checks Before Opening a PR

All pull requests targeting `main` run [GitHub Actions CI](.github/workflows/ci.yml). Run the exact same checks locally before pushing:

```bash
# 1. Shared package & security lockdown tests (Vitest)
npm test

# 2. TypeScript checks & Vite production build
npm run build
npx tsc -p supabase/functions/tsconfig.json --noEmit

# 3. Python daemon tests (including JS <-> Python cross-language crypto parity)
PYTHONPATH=apps/daemon apps/daemon/.venv/bin/pytest apps/daemon
```

If you modify SQL migrations:
* Add a new timestamped migration under `supabase/migrations/` and keep `supabase/full_schema.sql` in sync.
* Verify [`supabase/tests/test_anon_lockdown_and_rls.sql`](supabase/tests/test_anon_lockdown_and_rls.sql) passes in a Supabase SQL Editor / Postgres instance.

---

## 5. Pull Request Guidelines

1. Fork the repository and create a focused branch (`feat/...`, `fix/...`, `docs/...`).
2. Keep PRs scoped and small; include tests for bug fixes and new features.
3. Update relevant documentation (`README.md`, `docs/architecture/`, or `docs/decisions/`) in the same PR.
4. Confirm no personal tokens, `.env` files, or `supabase/.temp/` artifacts are staged (`git status`).

---

## 6. Reporting Security Vulnerabilities

Please **do not** open a public GitHub issue for suspected security vulnerabilities (cryptography, RLS bypasses, Edge Function auth, or daemon privilege issues).

Instead, report them privately via **GitHub Private Vulnerability Reporting** (`Security` tab -> `Advisories` -> `Report a vulnerability` on the repository page) so a fix can be prepared before public disclosure.

---

## License

By contributing to PrintIt, you agree that your contributions will be licensed under the **GNU General Public License v3.0 (`GPL-3.0`)** — see [LICENSE](LICENSE).
