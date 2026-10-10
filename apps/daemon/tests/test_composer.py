"""Unit tests for daemon layout composer."""

import io
import unittest
from PIL import Image

from printit_daemon.composer import compose_print_page, mm_to_px, DPI
from printit_daemon.constants import A4_PAGE


class TestDaemonComposer(unittest.TestCase):
    def setUp(self):
        # Create a small sample image
        img = Image.new("RGB", (100, 100), color=(255, 0, 0))
        buf = io.BytesIO()
        img.save(buf, format="JPEG")
        self.sample_bytes = buf.getvalue()

    def test_page_dimensions_a4_300dpi(self):
        page = compose_print_page(
            layout_type="1-on-1",
            slots=[{"slotIndex": 0, "fileIndex": 0, "crop": {"x": 0, "y": 0, "width": 1, "height": 1}}],
            decrypted_files={0: self.sample_bytes},
            owner_name="Asha Kapoor",
            owner_phone="+91 98765 43210",
            include_name_stamp=True
        )

        expected_w = mm_to_px(A4_PAGE["width_mm"], DPI)
        expected_h = mm_to_px(A4_PAGE["height_mm"], DPI)
        self.assertEqual(page.size, (expected_w, expected_h))

    def test_multi_slot_layouts(self):
        for layout in ["2-on-1", "3-on-1", "4-on-1"]:
            slots = [
                {"slotIndex": i, "fileIndex": 0, "crop": {"x": 0, "y": 0, "width": 1, "height": 1}}
                for i in range(4)
            ]
            page = compose_print_page(
                layout_type=layout,
                slots=slots,
                decrypted_files={0: self.sample_bytes},
                owner_name="Test User",
                include_name_stamp=False
            )
            self.assertEqual(page.mode, "RGB")
            self.assertEqual(page.size[0], mm_to_px(A4_PAGE["width_mm"], DPI))


if __name__ == "__main__":
    unittest.main()
