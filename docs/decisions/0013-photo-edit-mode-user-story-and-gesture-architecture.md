# Decision Record 0013: Photo Edit Mode User Story & Gesture Architecture

- **Status:** AGREED
- **Date:** 2026-10-11
- **Decided by:** Lead Engineer & Project Owner
- **Reference Wireframe:** Hand-drawn Photo Edit Mode with blurred sheet and floating action menu

---

## 1. User Story & Core Purpose

### The User Story
> **As a mobile or desktop user editing a photo on an A4 print sheet:**
> 1. I want to scroll the webpage vertically up and down without my touches getting trapped or frozen by photo slots.
> 2. When I long-press a photo (450ms) or click its settings icon, I want to enter **Photo Edit Mode**.
> 3. In Photo Edit Mode:
>    - The rest of the sheet, margins, and empty slots should become blurred (frosted background).
>    - My selected photo must remain crystal clear, elevated in sharp focus (`z-index: 30`).
>    - The 3-option action menu ("Fit to Border", "Fit to Center", "Rotate 90") must float **beside or below** my photo (so it NEVER covers or obscures the photo).
>    - I can zoom with two fingers (pinch) or pan with one finger on that active photo without scrolling the web page.
>    - When I tap anywhere on the blurred background or select an action, Edit Mode must cleanly exit, returning to normal view.
>    - Tapping the blurred background must **never** accidentally open the file selection dialog of empty slots underneath!

---

## 2. Technical Architecture & Component Map

The implementation is located in:
- Component: [`A4PreviewSheet.tsx`](file:///home/anush-kapoor/Documents/PrintIt/apps/web/src/components/A4PreviewSheet.tsx)
- Styles: [`index.css`](file:///home/anush-kapoor/Documents/PrintIt/apps/web/src/index.css)

### State & Tracking Refs

| Variable / Ref | Purpose | File Location |
| :--- | :--- | :--- |
| `activeMenuSlot: number \| null` | Stores the index of the slot currently in Edit Mode (`null` = normal view). | `A4PreviewSheet.tsx` |
| `justExitedEditModeRef: React.MutableRefObject<number>` | Stores the timestamp (`Date.now()`) when Edit Mode was closed. Blocks ghost clicks for 450ms. | `A4PreviewSheet.tsx` |
| `longPressTimerRef: React.MutableRefObject<Timeout>` | 450ms timer that transitions from passive touch to Edit Mode if finger does not drag > 8px. | `A4PreviewSheet.tsx` |
| `isPinchingRef / isDraggingRef` | Tracks 2-finger pinch scaling and 1-finger pan translation. | `A4PreviewSheet.tsx` |

---

## 3. Detailed Event & Interaction Flow

```
+---------------------------------------------------------------------------------+
|                               DEFAULT VIEW                                      |
|  - touch-action: pan-y (Slots pass through vertical page scroll)               |
|  - User swipes vertically -> Page scrolls smoothly                              |
|  - User touches & moves > 8px -> Timer cleared immediately                      |
+---------------------------------------------------------------------------------+
                                       |
                   User holds still for 450ms (or taps Sliders button)
                                       v
+---------------------------------------------------------------------------------+
|                             PHOTO EDIT MODE                                     |
|  1. .sheet-edit-backdrop renders at z-index: 20 (backdrop-filter: blur(10px))   |
|  2. Active slot elevated to z-index: 30 (active outline, sharp image)            |
|  3. Active slot switches to touch-action: none (captures pinch & pan)          |
|  4. .slot-action-popover floats beside or below the photo (getPopoverPlacement)  |
+---------------------------------------------------------------------------------+
                                       |
                User taps backdrop OR taps outside OR selects option
                                       v
+---------------------------------------------------------------------------------+
|                             EXIT EDIT MODE                                      |
|  1. exitEditMode() calls justExitedEditModeRef.current = Date.now()             |
|  2. activeMenuSlot set to null                                                  |
|  3. Ghost clicks intercepted: any click within 450ms on empty slots is dropped! |
|  4. System file picker is NEVER triggered by backdrop dismissal                 |
+---------------------------------------------------------------------------------+
```

---

## 4. Key Solutions to Subtle Mobile Gotchas

### A. Preventing Ghost Clicks on Empty Slots
- **The Problem:** In mobile browsers, tapping the backdrop dismisses it on `touchstart`/`pointerdown`. When the browser fires a delayed synthetic `click` ~300ms later, the backdrop is gone, and the click hits the empty slot underneath, inadvertently opening the file selector!
- **The Fix:**
  1. `justExitedEditModeRef` tracks the dismissal timestamp.
  2. Any slot `onClick` verifies `Date.now() - justExitedEditModeRef.current < 450`. If within the window, the click is dropped (`preventDefault()`, `stopPropagation()`).
  3. If `activeMenuSlot !== null`, clicking any slot closes Edit Mode without opening the file dialog.

### B. Popover Placement Beside/Below the Photo
- **The Problem:** Centering the popover with `top: 50%; left: 50%; transform: translate(-50%, -50%)` covers the photo completely, making it impossible to see the zoom/rotation changes.
- **The Fix:** `getPopoverPlacementStyle(slot)` positions the popover dynamically:
  - If slot is on the left half (`xMm < 105mm`): placed to the right (`left: calc(100% + 10px)`).
  - If slot is on the right half (`xMm >= 105mm`): placed to the left (`right: calc(100% + 10px)`).
  - If slot is wide (> 65% width): placed below (`top: calc(100% + 10px)`) or above.
  - `@keyframes popoverIn` uses CSS `scale: 0.94 -> 1` instead of `transform: translate(-50%, -50%)`, preserving dynamic positions.

### C. Visual Blur Appearance on Solid Flat Backgrounds
- **The Problem:** Blurring pure white `#ffffff` produces pure white `#ffffff`. In screenshots of empty cards, flat blur looks identical to unblurred.
- **The Fix:** Added a subtle frosted tint:
  - Light mode: `background: rgba(226, 232, 240, 0.65); backdrop-filter: blur(10px) brightness(0.97);`
  - Dark mode: `background: rgba(15, 23, 42, 0.45); backdrop-filter: blur(10px) saturate(130%);`
  - The frosted glass effect provides immediate visual feedback that the sheet is veiled and in Edit Mode.
