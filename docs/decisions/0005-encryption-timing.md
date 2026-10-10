# Decision Record 0005: Encryption Implementation Timing

- **Status:** AGREED
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner

---

## Context
We evaluated whether to build a temporary plaintext job pipeline in Milestone 4 and retrofit encryption in Milestone 5, or build the end-to-end encryption pipeline directly into Milestone 4 from day one.

---

## Decision
We chose **Option 1: Build Encryption directly into Milestone 4 (Unified Pipeline)**.

---

## Consequences
- No throwaway plaintext code will be written.
- The data model, manifest schema, libsodium X25519 key wrapping, XChaCha20-Poly1305 encryption, and `/dev/shm` RAM decryption will be present from the very first end-to-end print test.
- Supabase Storage and database will never receive or store unencrypted files, even during local development and milestone testing.
- Milestone 4 and Milestone 5 are merged into a single comprehensive milestone for the job pipeline and encryption engine.
