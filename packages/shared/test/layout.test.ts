import { describe, it, expect } from 'vitest';
import { LAYOUT_DEFINITIONS, A4_PAGE, LayoutType } from '../src/layout/dimensions.js';

describe('Layout Definitions & Geometry', () => {
  const layouts: LayoutType[] = ['1-on-1', '2-on-1', '3-on-1', '4-on-1'];

  it('defines all 4 required layouts for v1', () => {
    layouts.forEach((layout) => {
      expect(LAYOUT_DEFINITIONS[layout]).toBeDefined();
      expect(LAYOUT_DEFINITIONS[layout].slots.length).toBe(LAYOUT_DEFINITIONS[layout].slotCount);
    });
  });

  it('keeps all slots strictly within printable A4 boundaries', () => {
    const maxX = A4_PAGE.widthMm - A4_PAGE.marginRightMm;
    const maxY = A4_PAGE.heightMm - A4_PAGE.marginBottomMm;

    layouts.forEach((layoutKey) => {
      const def = LAYOUT_DEFINITIONS[layoutKey];
      def.slots.forEach((slot) => {
        expect(slot.xMm).toBeGreaterThanOrEqual(A4_PAGE.marginLeftMm);
        expect(slot.yMm).toBeGreaterThanOrEqual(A4_PAGE.marginTopMm);
        expect(slot.xMm + slot.widthMm).toBeLessThanOrEqual(maxX + 0.001); // float epsilon
        expect(slot.yMm + slot.heightMm).toBeLessThanOrEqual(maxY + 0.001);
      });
    });
  });

  it('ensures no slots overlap each other', () => {
    layouts.forEach((layoutKey) => {
      const def = LAYOUT_DEFINITIONS[layoutKey];
      for (let i = 0; i < def.slots.length; i++) {
        for (let j = i + 1; j < def.slots.length; j++) {
          const s1 = def.slots[i];
          const s2 = def.slots[j];

          const s1Right = s1.xMm + s1.widthMm;
          const s1Bottom = s1.yMm + s1.heightMm;
          const s2Right = s2.xMm + s2.widthMm;
          const s2Bottom = s2.yMm + s2.heightMm;

          // Standard AABB non-overlap condition:
          const noOverlap =
            s1Right <= s2.xMm ||
            s1.xMm >= s2Right ||
            s1Bottom <= s2.yMm ||
            s1.yMm >= s2Bottom;

          expect(noOverlap).toBe(true);
        }
      }
    });
  });

  it('places name stamp in bottom margin without colliding with slots', () => {
    layouts.forEach((layoutKey) => {
      const def = LAYOUT_DEFINITIONS[layoutKey];
      const stamp = def.nameStamp;

      expect(stamp.xMm).toBeGreaterThanOrEqual(A4_PAGE.marginLeftMm);
      expect(stamp.yMm + stamp.heightMm).toBeLessThanOrEqual(A4_PAGE.heightMm);

      def.slots.forEach((slot) => {
        expect(slot.yMm + slot.heightMm).toBeLessThan(stamp.yMm);
      });
    });
  });
});
