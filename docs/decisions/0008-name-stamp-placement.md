# Decision Record 0008: Name Stamp Placement & Formatting

- **Status:** AGREED
- **Date:** 2026-10-10
- **Decided by:** Lead Engineer & Project Owner

---

## Context
When a user opts into printing their identifying information to easily claim their sheets from a shared physical printer tray, we must decide where and how this metadata is rendered.

---

## Decision
We chose **Option 1: Footer in the Margin**.

---

## Specification
1. **Placement:** A neat, discrete single-line text stamp rendered in the bottom margin (e.g. 8–10mm from bottom edge, outside the image photo slots).
2. **Contents:**
   - User display name (from the immutable job snapshot).
   - Optional phone number (only if provided and opted in).
   - Date / Timestamp.
   - Example: `Printed for: Asha Kapoor • +91 98765 43210 • 10-Oct-2026`
3. **Interactive Preview:** The web app preview will visually show the footer margin stamp in real time whenever the toggle is activated, ensuring WYSIWYG fidelity.
4. **Daemon Rendering:** The Python daemon composition engine (`Pillow` / layout renderer) stamps this footer outside the image bounds before piping the file to CUPS.
