# Decision Record 0011: Mobile-First Responsive UI & Viewport Scaling

- **Status:** AGREED
- **Date:** 2026-10-11
- **Decided by:** Lead Engineer & Project Owner

---

## Context
PrintIt is designed as a phone-first web application. In real-world mobile usage:
1. Users frequently enable accessibility settings on their phones (e.g. system font scaling at 125%–200%).
2. Mobile Chrome and Android WebViews apply OS-level `font-size` scaling to `rem` and percentage text, causing fixed-height containers with flex margins to clip bottom elements.
3. Complex touch gestures (pinch-to-zoom, pan, long-press) can conflict with button clicks if event bubbling and `touch-action` styles are not isolated.
4. Sheet previews must maintain exact physical A4 aspect ratio (210×297mm) without hardcoded pixel offsets that break across phone screen sizes.

---

## Decision
We enforce strict **Mobile-First Responsive Guidelines** across all components:

### 1. Zero Outer Padding on Aspect-Ratio Print Sheets
- Physical margins (e.g., 10mm top/left/right, 16mm bottom) are already calculated inside `@printit/shared` millimeter slot definitions (`xMm`, `yMm`, `widthMm`, `heightMm`).
- `.a4-sheet` must have `aspect-ratio: 210 / 297` with `padding: 0`.
- `.sheet-slots-area` must be `position: absolute; inset: 0; width: 100%; height: 100%;` so millimeter percentages map 1:1 to the sheet bounds without double-margining or overflow clipping.

### 2. Isolation of Sheet Metadata Stamps
- Any WYSIWYG margin footer (`.sheet-footer-stamp`) is positioned absolutely (`bottom: 1.8%; left: 4.76%; right: 4.76%`) with `pointer-events: none` and clamped fluid font size (`clamp(6px, 1.8vw, 7.5px)`). It must never be a flex child that robs layout height from slots.

### 3. Light Mode Theme Integrity
- Empty canvas spaces within photo slots must always respect `var(--sheet-slot-bg)` (white / light slate in light mode, `#1e293b` in dark mode).
- Hardcoded black (`#000`) backgrounds are strictly prohibited when zooming out or panning in Light Mode.

### 4. Touch & Pointer Event Isolation on Action Menus
- Interactive menus (e.g., `.slot-action-popover`) inside gesture-monitored containers (`touch-action: none`) must:
  - Have `touch-action: manipulation;` and `pointer-events: auto;`.
  - Explicitly stop propagation for `touchstart`, `touchmove`, `touchend`, `pointerdown`, `pointermove`, `pointerup`, `mousedown`, `mousemove`, `mouseup`, and `click`.
  - Parent touch-move and mouse-move listeners must verify `!target.closest('.slot-action-popover')` so micro-jitter does not trigger drag detection or cancel child button click synthesization.

### 5. Resilient PDF.js Lifecycle & Worker Isolation
- When using inlined workers (`?worker&inline`), PDF.js registers ports in an internal `#workerPorts` map. Reusing a static `workerPort` across multiple documents or retry attempts causes PDF.js to throw `"Cannot use more than one PDFWorker per port"`.
- PDF.js must instantiate a dedicated `new PdfjsWorker()` and `new pdfjsLib.PDFWorker({ port })` per preview task, passed directly to `getDocument({ worker })`, and explicitly cleaned up on unmount or file replacement.
- PDF rendering must be 100% offline-first to never block on external CDN font/cMap servers.

### 6. Prevention of Horizontal Viewport Expansion
- In CSS Grid, tracks must use `minmax(0, 1fr)` rather than bare `1fr` to prevent children with intrinsic content sizes (canvases, preformatted text, long filenames) from pushing the grid column wider than `100vw`.
- All cards, headers, and toolbars (`.mode-tabs`, `.control-card`, `.preview-container`, `.pdf-canvas-container`) must enforce `width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box;`.
- Interactive file headers must specify `flex-wrap: wrap` and text truncation (`overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`) so long filenames and action buttons never force horizontal scrolling on mobile viewports.
- The PDF preview canvas width must be computed against the inner available container width excluding padding (`containerWidth - paddingLeft - paddingRight`) with `max-width: 100%` so zoom scale at 100% fits within mobile phone screens without overflowing.
