"""Unit tests for daemon shared constants using standard library unittest."""

import unittest
from printit_daemon.constants import (
    LAYOUTS,
    A4_PAGE,
    DEFAULT_NAME_STAMP,
    build_manifest_aad,
    build_file_aad,
)


class TestDaemonConstants(unittest.TestCase):
    def test_required_layouts_defined(self):
        for name in ["1-on-1", "2-on-1", "3-on-1", "4-on-1"]:
            self.assertIn(name, LAYOUTS)
            self.assertEqual(len(LAYOUTS[name]["slots"]), LAYOUTS[name]["slot_count"])

    def test_slots_within_printable_bounds(self):
        max_x = A4_PAGE["width_mm"] - A4_PAGE["margin_right_mm"]
        max_y = A4_PAGE["height_mm"] - A4_PAGE["margin_bottom_mm"]

        for layout in LAYOUTS.values():
            for slot in layout["slots"]:
                self.assertGreaterEqual(slot["x_mm"], A4_PAGE["margin_left_mm"])
                self.assertGreaterEqual(slot["y_mm"], A4_PAGE["margin_top_mm"])
                self.assertLessEqual(slot["x_mm"] + slot["width_mm"], max_x + 0.001)
                self.assertLessEqual(slot["y_mm"] + slot["height_mm"], max_y + 0.001)

    def test_slots_do_not_overlap(self):
        for layout in LAYOUTS.values():
            slots = layout["slots"]
            for i in range(len(slots)):
                for j in range(i + 1, len(slots)):
                    s1 = slots[i]
                    s2 = slots[j]
                    no_overlap = (
                        s1["x_mm"] + s1["width_mm"] <= s2["x_mm"]
                        or s1["x_mm"] >= s2["x_mm"] + s2["width_mm"]
                        or s1["y_mm"] + s1["height_mm"] <= s2["y_mm"]
                        or s1["y_mm"] >= s2["y_mm"] + s2["height_mm"]
                    )
                    self.assertTrue(no_overlap, f"Overlap in {layout['layout']} between slot {i} and {j}")

    def test_name_stamp_position(self):
        stamp = DEFAULT_NAME_STAMP
        self.assertGreaterEqual(stamp["x_mm"], A4_PAGE["margin_left_mm"])
        self.assertLessEqual(stamp["y_mm"] + stamp["height_mm"], A4_PAGE["height_mm"])

        for layout in LAYOUTS.values():
            for slot in layout["slots"]:
                self.assertLess(slot["y_mm"] + slot["height_mm"], stamp["y_mm"])

    def test_aad_builders(self):
        self.assertEqual(build_manifest_aad("job1", "printer1"), b"printit:v1:manifest:job1:printer1")
        self.assertEqual(build_file_aad("job1", "printer1", 0), b"printit:v1:file:job1:printer1:0")


if __name__ == "__main__":
    unittest.main()
