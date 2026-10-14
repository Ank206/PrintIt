# Decision Record 0018: WYSIWYG Client-Side Photo Slot Baking

- **Status:** AGREED
- **Date:** 2026-10-13
- **Decided by:** Lead Engineer & Project Owner
- **Reference:** [AI_CONTEXT.md](file:///home/anush-kapoor/Documents/PrintIt/AI_CONTEXT.md), [DDR 0012](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0012-photo-edit-mode-and-gesture-isolation.md), [DDR 0013](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0013-photo-edit-mode-user-story-and-gesture-architecture.md), [DDR 0017](file:///home/anush-kapoor/Documents/PrintIt/docs/decisions/0017-lan-over-http-dev-testing-and-tunneling.md)

---

## 1. Context & The Modification Failure Problem

In PrintIt Milestone 5, users can interactively edit photo slots on mobile touchscreens:
- **Pinch-to-zoom:** Sets `scale` (e.g. 1.2x to 3.5x).
- **Drag-to-pan:** Computes `offsetX` and `offsetY` in CSS screen pixels (e.g. `+45px`, `-20px`).
- **Rotate:** Increments rotation in 90-degree steps.
- **Fit mode:** Toggles between `cover` ("Fit to Border") and `contain` ("Fit to Center").

### The Failure Mechanism:
Previously, raw files were sent along with un-normalized screen pixel coordinates (`crop.x = offsetX`, `crop.y = offsetY`).
1. **Coordinate Mismatch:** The Python daemon's `composer.py` treated `x` and `y` as normalized fractions of the image dimension (`0.0` to `1.0`). Receiving `45` or `-20` caused bounding box calculations to clamp `[left, top, right, bottom]` down to an extreme **1x1 pixel microscopic dot** (`(0, 0, 1, 1)` or `(img_w - 1, img_h - 1, img_w, img_h)`).
2. **Missing Transform Features:** The daemon completely ignored `zoom` (`crop.zoom`) and `fitMode` (`contain` vs `cover`), hardcoding standard `cover` fits.
3. **Blank Printouts:** Stretching a single 1x1 white/transparent border pixel over an entire A4 slot caused the Epson printer to print a completely blank sheet or skip inking.

---

## 2. Options Considered

### Option A: WYSIWYG Client-Side Canvas Baking (Selected)
Before encrypting with Libsodium WebAssembly, the client renders each active photo slot onto an off-screen HTML5 `<canvas>` dimensioned to the exact 300 DPI millimeter target of that slot.
- **Pros:**
  - **100% WYSIWYG:** What the user sees on their phone preview is pixel-for-pixel what feeds into the printer.
  - Zero coordinate translation drift between CSS matrices (`transform-origin: center center`, `translate3d`, `rotate`, `scale`) and Python Pillow.
  - Compresses multi-megapixel camera photos (15+ MB) into high-res 300 DPI slot-fitted JPEGs (1-2 MB), speeding up encryption, Supabase upload, and RAM decryption.
  - Preserves E2EE: all rendering happens in browser RAM before encryption.
- **Cons:**
  - Minor CPU usage in the browser to rasterize the canvas prior to submission (typically <100ms on modern phones).

### Option B: Complex Coordinate Normalization in Python Composer
Translate browser CSS touch gestures, device pixel ratios, and viewport container dimensions into a normalized bounding box $[x_0, y_0, x_1, y_1]$ sent in the manifest, and rewrite `composer.py` to support `zoom`, `contain`, `cover`, and arbitrary rotation.
- **Pros:**
  - Preserves raw uploaded file bytes in storage.
- **Cons:**
  - Prone to aspect ratio distortion and edge-clamping drift across varying mobile viewport sizes.
  - High complexity in synchronizing CSS transform-origin math with Pillow image coordinates.

---

## 3. Decision & Architecture

We adopt **Option A (WYSIWYG Client-Side Canvas Baking)**:

1. **Client-Side Baking Engine (`bakeSlotToBlob`):**
   - Implemented in `@printit/shared` / `apps/web/src/utils/imageBaker.ts`.
   - Uses slot millimeter dimensions (`slot.widthMm`, `slot.heightMm`) from `LAYOUT_DEFINITIONS` to compute exact 300 DPI canvas dimensions:
     $$\text{width}_{\text{px}} = \text{round}\left(\frac{\text{width}_{\text{mm}} \times 300}{25.4}\right), \quad \text{height}_{\text{px}} = \text{round}\left(\frac{\text{height}_{\text{mm}} \times 300}{25.4}\right)$$
   - Computes normalized pan fraction relative to the rendered screen slot container:
     $$f_x = \frac{\text{offsetX}}{\text{screenW}}, \quad f_y = \frac{\text{offsetY}}{\text{screenH}}$$
   - Applies the 2D transform stack around canvas center:
     $$\text{translate}(\Delta X, \Delta Y) \to \text{rotate}(\theta) \to \text{scale}(s)$$
   - Draws with high-quality smoothing and exports an sRGB JPEG blob (0.95 quality).

2. **Manifest Normalization:**
   - Because the baked blob is already transformed to the target slot geometry, `manifestSlots` are submitted with identity crop values (`x: 0, y: 0, width: 1, height: 1, rotation: 0, zoom: 1.0`).

3. **Daemon Resilience (`composer.py`):**
   - `composer.py` paste logic seamlessly takes the slot-fitted image and places it at `(slot_x_px, slot_y_px)`.
   - Adds defensive bounds checking so even if non-identity crop parameters are received, coordinates are properly clamped without collapsing to 1x1 pixels.

4. **Cryptographic Integrity:**
   - E2EE is strictly preserved: the baked JPEG blob is encrypted using Libsodium XChaCha20-Poly1305 in browser RAM before upload. Cloud storage only sees ciphertext blobs.

---

## 4. Scope & Tracked Post-v1 Enhancements

- **Current v1 Scope:** WYSIWYG canvas baking applies exclusively to the **Photo Print workflow** (Milestone 5), where touch gestures (pinch-to-zoom, pan, rotate, fit-to-border/center) alter the photo layout inside the A4 sheet.
- **Documents / PDF Workflow (Tracked Post-v1):** 
  - In v1, the Documents tab transmits raw vector PDF bytes directly to CUPS to ensure crisp vector typography and native multi-page pagination.
  - Interactive canvas zoom/crop modifications for PDFs are not baked into the file payload in v1.
  - **Issue Tracked:** Post-v1 enhancement to introduce interactive PDF page cropping/scaling (e.g. via PDF.js viewport rasterization or PyPDF2/Pygmt vector transform).
