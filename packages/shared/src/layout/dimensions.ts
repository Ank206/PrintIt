import { LayoutType } from '../types/index.js';

export interface PageDimensions {
  widthMm: number;
  heightMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
}

export interface SlotRectMm {
  slotIndex: number;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
}

export interface NameStampConfig {
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  fontSizePt: number;
}

export interface LayoutDefinition {
  layout: LayoutType;
  name: string;
  slotCount: number;
  page: PageDimensions;
  slots: SlotRectMm[];
  nameStamp: NameStampConfig;
}

export const A4_PAGE: PageDimensions = {
  widthMm: 210.0,
  heightMm: 297.0,
  marginTopMm: 10.0,
  marginBottomMm: 16.0, // Space for 10-15mm bottom margin & name stamp
  marginLeftMm: 10.0,
  marginRightMm: 10.0,
};

export const DEFAULT_NAME_STAMP: NameStampConfig = {
  xMm: 10.0,
  yMm: 288.0, // Near bottom edge (297 - 9mm)
  widthMm: 190.0,
  heightMm: 5.0,
  fontSizePt: 8.5,
};

const GAP_MM = 6.0;
const PRINTABLE_WIDTH_MM = A4_PAGE.widthMm - A4_PAGE.marginLeftMm - A4_PAGE.marginRightMm; // 190.0 mm
const PRINTABLE_HEIGHT_MM = A4_PAGE.heightMm - A4_PAGE.marginTopMm - A4_PAGE.marginBottomMm; // 271.0 mm

const HALF_WIDTH_MM = (PRINTABLE_WIDTH_MM - GAP_MM) / 2; // 92.0 mm
const HALF_HEIGHT_MM = (PRINTABLE_HEIGHT_MM - GAP_MM) / 2; // 132.5 mm

export const LAYOUT_DEFINITIONS: Record<LayoutType, LayoutDefinition> = {
  '1-on-1': {
    layout: '1-on-1',
    name: '1 on 1 (Full Sheet)',
    slotCount: 1,
    page: A4_PAGE,
    nameStamp: DEFAULT_NAME_STAMP,
    slots: [
      {
        slotIndex: 0,
        xMm: A4_PAGE.marginLeftMm,
        yMm: A4_PAGE.marginTopMm,
        widthMm: PRINTABLE_WIDTH_MM,
        heightMm: PRINTABLE_HEIGHT_MM,
      },
    ],
  },
  '2-on-1': {
    layout: '2-on-1',
    name: '2 on 1 (Stacked)',
    slotCount: 2,
    page: A4_PAGE,
    nameStamp: DEFAULT_NAME_STAMP,
    slots: [
      {
        slotIndex: 0,
        xMm: A4_PAGE.marginLeftMm,
        yMm: A4_PAGE.marginTopMm,
        widthMm: PRINTABLE_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
      {
        slotIndex: 1,
        xMm: A4_PAGE.marginLeftMm,
        yMm: A4_PAGE.marginTopMm + HALF_HEIGHT_MM + GAP_MM,
        widthMm: PRINTABLE_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
    ],
  },
  '3-on-1': {
    layout: '3-on-1',
    name: '3 on 1 (Wireframe Split)',
    slotCount: 3,
    page: A4_PAGE,
    nameStamp: DEFAULT_NAME_STAMP,
    slots: [
      // Top Left
      {
        slotIndex: 0,
        xMm: A4_PAGE.marginLeftMm,
        yMm: A4_PAGE.marginTopMm,
        widthMm: HALF_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
      // Top Right
      {
        slotIndex: 1,
        xMm: A4_PAGE.marginLeftMm + HALF_WIDTH_MM + GAP_MM,
        yMm: A4_PAGE.marginTopMm,
        widthMm: HALF_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
      // Bottom Full Width
      {
        slotIndex: 2,
        xMm: A4_PAGE.marginLeftMm,
        yMm: A4_PAGE.marginTopMm + HALF_HEIGHT_MM + GAP_MM,
        widthMm: PRINTABLE_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
    ],
  },
  '4-on-1': {
    layout: '4-on-1',
    name: '4 on 1 (2x2 Grid)',
    slotCount: 4,
    page: A4_PAGE,
    nameStamp: DEFAULT_NAME_STAMP,
    slots: [
      // Top Left
      {
        slotIndex: 0,
        xMm: A4_PAGE.marginLeftMm,
        yMm: A4_PAGE.marginTopMm,
        widthMm: HALF_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
      // Top Right
      {
        slotIndex: 1,
        xMm: A4_PAGE.marginLeftMm + HALF_WIDTH_MM + GAP_MM,
        yMm: A4_PAGE.marginTopMm,
        widthMm: HALF_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
      // Bottom Left
      {
        slotIndex: 2,
        xMm: A4_PAGE.marginLeftMm,
        yMm: A4_PAGE.marginTopMm + HALF_HEIGHT_MM + GAP_MM,
        widthMm: HALF_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
      // Bottom Right
      {
        slotIndex: 3,
        xMm: A4_PAGE.marginLeftMm + HALF_WIDTH_MM + GAP_MM,
        yMm: A4_PAGE.marginTopMm + HALF_HEIGHT_MM + GAP_MM,
        widthMm: HALF_WIDTH_MM,
        heightMm: HALF_HEIGHT_MM,
      },
    ],
  },
};
