# Agent Instructions & Guidelines

All AI agents and assistants working in this repository must first read [AI_CONTEXT.md](file:///home/anush-kapoor/Documents/PrintIt/AI_CONTEXT.md) and [cloudprint-v1-agent-brief.md](file:///home/anush-kapoor/Documents/PrintIt/cloudprint-v1-agent-brief.md) before writing code or making architectural changes.

## Core Rules:
1. Review all architectural decisions in `docs/decisions/` before proposing new approaches.
2. All non-trivial decisions require listing options, pros/cons, recommendation, and user sign-off.
3. Every decision must be accompanied by a numbered Design Decision Record in `docs/decisions/`.
4. End-to-end encryption is mandatory: no unencrypted blobs in cloud storage or on persistent disk.
