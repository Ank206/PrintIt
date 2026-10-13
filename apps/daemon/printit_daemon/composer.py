"""
A4 Layout Composition Engine for the PrintIt Linux Daemon.
Uses Pillow to render 1-on-1, 2-on-1, 3-on-1, and 4-on-1 layouts at 300 DPI
with millimeter precision and margin footer name stamps.
"""

import io
from datetime import datetime
from typing import Dict, Any, List, Optional
from PIL import Image, ImageDraw, ImageFont, ImageOps

from printit_daemon.constants import (
    LAYOUTS,
    A4_PAGE,
    DEFAULT_NAME_STAMP,
)

DPI = 300


def mm_to_px(mm: float, dpi: int = DPI) -> int:
    """Converts millimeters to pixels at target DPI."""
    return round(mm * dpi / 25.4)


def compose_print_page(
    layout_type: str,
    slots: List[Dict[str, Any]],
    decrypted_files: Dict[int, bytes],
    owner_name: str,
    owner_phone: Optional[str] = None,
    include_name_stamp: bool = True,
    color: bool = True,
    timestamp: Optional[int] = None,
) -> Image.Image:
    """
    Renders an A4 page with millimeter-exact layout slots and margin footer stamp.
    Returns: PIL Image in RGB (or Grayscale if color=False).
    """
    if layout_type not in LAYOUTS:
        raise ValueError(f"Unsupported layout type: {layout_type}")

    layout_def = LAYOUTS[layout_type]

    # Create blank white A4 canvas
    page_w_px = mm_to_px(A4_PAGE["width_mm"])
    page_h_px = mm_to_px(A4_PAGE["height_mm"])
    page = Image.new("RGB", (page_w_px, page_h_px), color=(255, 255, 255))

    # Render each slot
    for slot_info in slots:
        slot_idx = slot_info.get("slotIndex", 0)
        file_idx = slot_info.get("fileIndex", 0)
        crop_data = slot_info.get("crop", {})

        # Find layout slot coordinate
        slot_rect = next((s for s in layout_def["slots"] if s["slot_index"] == slot_idx), None)
        if not slot_rect:
            continue

        file_bytes = decrypted_files.get(file_idx)
        if not file_bytes:
            continue

        # Open and orient image
        try:
            img = Image.open(io.BytesIO(file_bytes))
            img = ImageOps.exif_transpose(img)
            img = img.convert("RGB")
        except Exception as e:
            raise ValueError(f"Failed to decode image for slot {slot_idx}: {str(e)}") from e

        # Apply rotation if specified
        rotation = crop_data.get("rotation", 0)
        if rotation in (90, 180, 270):
            # Counter-clockwise rotation in PIL
            img = img.rotate(-rotation, expand=True)

        # Apply normalized crop if specified and valid
        crop_x = float(crop_data.get("x", 0.0))
        crop_y = float(crop_data.get("y", 0.0))
        crop_w = float(crop_data.get("width", 1.0))
        crop_h = float(crop_data.get("height", 1.0))

        # Only crop if valid normalized coordinates are supplied, avoiding 1x1 pixel collapse
        if 0.0 <= crop_x < 1.0 and 0.0 <= crop_y < 1.0 and crop_w > 0.0 and crop_h > 0.0:
            if crop_x > 0.0 or crop_y > 0.0 or crop_w < 1.0 or crop_h < 1.0:
                img_w, img_h = img.size
                left = int(crop_x * img_w)
                top = int(crop_y * img_h)
                right = int(min(1.0, crop_x + crop_w) * img_w)
                bottom = int(min(1.0, crop_y + crop_h) * img_h)

                if right > left and bottom > top:
                    img = img.crop((left, top, right, bottom))

        # Target slot dimensions in pixels
        target_slot_w_px = mm_to_px(slot_rect["width_mm"])
        target_slot_h_px = mm_to_px(slot_rect["height_mm"])
        target_slot_x_px = mm_to_px(slot_rect["x_mm"])
        target_slot_y_px = mm_to_px(slot_rect["y_mm"])

        # Resize image using high quality Lanczos resampling to fill target slot
        resized_img = ImageOps.fit(
            img,
            (target_slot_w_px, target_slot_h_px),
            method=Image.Resampling.LANCZOS
        )

        # Paste onto A4 canvas
        page.paste(resized_img, (target_slot_x_px, target_slot_y_px))

    # Render margin footer name stamp if requested
    if include_name_stamp and owner_name:
        draw = ImageDraw.Draw(page)
        date_str = datetime.fromtimestamp(timestamp or int(datetime.now().timestamp())).strftime("%d-%b-%Y")

        parts = [f"Printed for: {owner_name}"]
        if owner_phone:
            parts.append(owner_phone)
        parts.append(date_str)
        footer_text = "  •  ".join(parts)

        # Margin stamp position (near bottom margin)
        stamp_x_px = mm_to_px(DEFAULT_NAME_STAMP["x_mm"])
        stamp_y_px = mm_to_px(DEFAULT_NAME_STAMP["y_mm"])

        # Draw footer text
        try:
            # Default or truetype font
            font = ImageFont.load_default(size=mm_to_px(3.0))
        except Exception:
            font = ImageFont.load_default()

        draw.text((stamp_x_px, stamp_y_px), footer_text, fill=(70, 70, 70), font=font)

    # Convert to black and white if color=False
    if not color:
        page = page.convert("L").convert("RGB")

    return page
