# Decision Record 0012: Photo Edit Mode & Gesture Isolation

- **Status:** AGREED
- **Date:** 2026-10-11
- **Decided by:** Lead Engineer & Project Owner

---

## Context
In previous revisions, `touch-action: none` was applied unconditionally to all photo slots to enable two-finger pinch-to-zoom and panning. However, on mobile devices, this prevented users from scrolling the web page vertically whenever their finger touched a photo slot. The user wireframe defines an explicit mode switch:
1. Normal page viewing must retain native vertical scrolling.
2. Only upon long-pressing an image does the application enter Photo Edit Mode.
3. In Photo Edit Mode, the entire preview sheet is blurred except for the selected photo and the 3-option floating menu ("Fit to Border", "Fit to Center", "Rotate 90").

---

## Decision
We implement a two-state gesture model:

### 1. Default State (Page Scroll Enabled)
- All photo slots have `touch-action: pan-y` (allowing native vertical page scrolling).
- Pressing on a photo starts a 450ms long-press timer.
- If the finger moves vertically by > 10px before 450ms elapses, the long-press timer cancels immediately, allowing uninterrupted native page scrolling.

### 2. Photo Edit Mode (Active on Long-Press)
- When long-press fires (or the edit toolbar button is pressed), `activeMenuSlot` is set.
- A full-sheet blurred backdrop (`backdrop-filter: blur(8px)`) overlays the sheet. All unselected slots, margins, and controls are blurred.
- The active photo slot is elevated with `z-index: 30` and remains sharp, clear, and unblurred.
- Inside the active slot, `touch-action: none` is activated, enabling two-finger pinch-to-zoom and drag panning.
- The floating 3-option action menu renders above the active photo:
  1. **Fit to Border** (`fitMode: 'cover'`)
  2. **Fit to Center** (`fitMode: 'contain'`)
  3. **Rotate 90** (`rotation: +90°`)
  4. Zoom in / Zoom out precision buttons.
- Tapping outside the active slot or on the backdrop exits edit mode and restores native vertical page scrolling.
