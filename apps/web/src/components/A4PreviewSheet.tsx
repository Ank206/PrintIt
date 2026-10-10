import React, { useRef, useState } from 'react';
import { Plus, X, RotateCw, Maximize2, Minimize2, Sliders } from 'lucide-react';
import { LayoutType, LAYOUT_DEFINITIONS, A4_PAGE } from '@printit/shared';

export interface SlotConfig {
  fitMode: 'cover' | 'contain';
  rotation: number; // 0, 90, 180, 270
}

interface A4PreviewSheetProps {
  layout: LayoutType;
  photoPreviews: (string | null)[];
  onPhotoSelected: (slotIndex: number, file: File) => void;
  onPhotoRemoved: (slotIndex: number) => void;
  includeNameStamp: boolean;
  displayName: string;
  phone?: string | null;
  color: boolean;
  slotConfigs: SlotConfig[];
  onUpdateSlotConfig: (slotIndex: number, update: Partial<SlotConfig>) => void;
  readOnly?: boolean;
}

export const A4PreviewSheet: React.FC<A4PreviewSheetProps> = ({
  layout,
  photoPreviews,
  onPhotoSelected,
  onPhotoRemoved,
  includeNameStamp,
  displayName,
  phone,
  color,
  slotConfigs,
  onUpdateSlotConfig,
  readOnly = false,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeSlotRef = useRef<number>(0);
  const longPressTimerRef = useRef<any>(null);

  // Active slot index displaying the action menu
  const [activeMenuSlot, setActiveMenuSlot] = useState<number | null>(null);

  // Outside click & touch dismissal for the popover
  React.useEffect(() => {
    if (activeMenuSlot === null) return;
    const handleOutsideClick = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.slot-action-popover') && !target.closest('.slot-toolbar-btn')) {
        setActiveMenuSlot(null);
      }
    };
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('touchstart', handleOutsideClick);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('touchstart', handleOutsideClick);
    };
  }, [activeMenuSlot]);

  const layoutDef = LAYOUT_DEFINITIONS[layout];
  const currentDateStr = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const handleSlotClick = (slotIndex: number) => {
    if (readOnly) return;
    activeSlotRef.current = slotIndex;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onPhotoSelected(activeSlotRef.current, file);
    }
  };

  // Touch long press handlers (from user wireframe)
  const handleTouchStart = (slotIndex: number) => {
    if (readOnly || !photoPreviews[slotIndex]) return;
    longPressTimerRef.current = setTimeout(() => {
      setActiveMenuSlot(slotIndex);
    }, 500); // 500ms long press
  };

  const handleTouchEnd = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
    }
  };

  const handleRotate = (slotIndex: number) => {
    const currentRot = slotConfigs[slotIndex]?.rotation || 0;
    const nextRot = (currentRot + 90) % 360;
    onUpdateSlotConfig(slotIndex, { rotation: nextRot });
  };

  const handleSetFitMode = (slotIndex: number, fitMode: 'cover' | 'contain') => {
    onUpdateSlotConfig(slotIndex, { fitMode });
  };

  return (
    <div className="preview-container">
      <div className="preview-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <span className="preview-title">Preview • A4 Sheet (210×297mm)</span>
          <span className={`preview-mode-tag ${color ? 'color' : 'bw'}`}>
            {color ? 'Color' : 'B&W'}
          </span>
        </div>
        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
          {layoutDef.name} ({layoutDef.slotCount} {layoutDef.slotCount === 1 ? 'slot' : 'slots'})
        </span>
      </div>

      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        accept="image/jpeg,image/png,image/webp,image/heic"
        style={{ display: 'none' }}
      />

      {/* A4 Sheet with exact 210:297 aspect ratio */}
      <div
        className={`a4-sheet ${!color ? 'grayscale-mode' : ''}`}
        id="a4-preview-canvas"
      >
        <div className="sheet-slots-area">
          {layoutDef.slots.map((slot) => {
            const previewUrl = photoPreviews[slot.slotIndex];
            const config = slotConfigs[slot.slotIndex] || { fitMode: 'cover', rotation: 0 };
            const isMenuOpen = activeMenuSlot === slot.slotIndex;

            // Calculate percentage position based on millimeter definitions
            const leftPct = (slot.xMm / A4_PAGE.widthMm) * 100;
            const topPct = (slot.yMm / A4_PAGE.heightMm) * 100;
            const widthPct = (slot.widthMm / A4_PAGE.widthMm) * 100;
            const heightPct = (slot.heightMm / A4_PAGE.heightMm) * 100;

            return (
              <div
                key={slot.slotIndex}
                className={`photo-slot ${previewUrl ? 'has-image' : ''}`}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                }}
                onClick={() => !previewUrl && handleSlotClick(slot.slotIndex)}
                onTouchStart={() => handleTouchStart(slot.slotIndex)}
                onTouchEnd={handleTouchEnd}
                onMouseDown={() => handleTouchStart(slot.slotIndex)}
                onMouseUp={handleTouchEnd}
              >
                {previewUrl ? (
                  <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
                    <img
                      src={previewUrl}
                      alt={`Slot ${slot.slotIndex + 1}`}
                      className="slot-image-preview"
                      style={{
                        objectFit: config.fitMode,
                        transform: `rotate(${config.rotation}deg)`,
                        filter: `${!color ? 'grayscale(100%) contrast(1.08)' : ''} ${isMenuOpen ? 'blur(6px) brightness(0.85)' : ''}`.trim() || 'none',
                        transition: 'transform 0.25s ease, filter 0.25s ease',
                      }}
                    />

                    {!readOnly && (
                      <>
                        {/* Slot quick toolbar on top right */}
                        <div
                          style={{
                            position: 'absolute',
                            top: '4px',
                            right: '4px',
                            display: 'flex',
                            gap: '4px',
                            zIndex: 10,
                          }}
                        >
                          {/* Options popover trigger */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveMenuSlot(isMenuOpen ? null : slot.slotIndex);
                            }}
                            className="slot-toolbar-btn"
                            title="Adjust photo fit & rotate"
                          >
                            <Sliders size={13} />
                          </button>

                          {/* Remove photo button */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPhotoRemoved(slot.slotIndex);
                              setActiveMenuSlot(null);
                            }}
                            className="slot-toolbar-btn slot-toolbar-btn-danger"
                            title="Remove Photo"
                          >
                            <X size={13} />
                          </button>
                        </div>

                        {/* Interactive Wireframe Popover Menu with blurred backdrop */}
                        {isMenuOpen && (
                          <>
                            <div
                              className="slot-blur-backdrop"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveMenuSlot(null);
                              }}
                            />
                            <div
                              className="slot-action-popover"
                              onClick={(e) => e.stopPropagation()}
                            >
                            <button
                              type="button"
                              className={`slot-menu-btn ${config.fitMode === 'cover' ? 'active' : ''}`}
                              onClick={() => {
                                handleSetFitMode(slot.slotIndex, 'cover');
                                setActiveMenuSlot(null);
                              }}
                            >
                              <Maximize2 size={13} />
                              <span>Fit to Border</span>
                            </button>

                            <button
                              type="button"
                              className={`slot-menu-btn ${config.fitMode === 'contain' ? 'active' : ''}`}
                              onClick={() => {
                                handleSetFitMode(slot.slotIndex, 'contain');
                                setActiveMenuSlot(null);
                              }}
                            >
                              <Minimize2 size={13} />
                              <span>Fit to Center</span>
                            </button>

                            <button
                              type="button"
                              className="slot-menu-btn"
                              onClick={() => handleRotate(slot.slotIndex)}
                            >
                              <RotateCw size={13} />
                              <span>Rotate 90° ({config.rotation}°)</span>
                            </button>
                          </div>
                        </>
                      )}
                    </>
                  )}
                  </div>
                ) : (
                  <div className="slot-add-placeholder">
                    <div
                      style={{
                        width: '36px',
                        height: '36px',
                        borderRadius: '50%',
                        background: 'var(--placeholder-circle-bg, #e2e8f0)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--placeholder-circle-fg, #475569)',
                      }}
                    >
                      <Plus size={20} />
                    </div>
                    <span>Add Photo</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Live WYSIWYG margin footer name stamp */}
        {includeNameStamp && (
          <div className="sheet-footer-stamp">
            Printed for: {displayName || 'User'}
            {phone ? `  •  ${phone}` : ''}  •  {currentDateStr}
          </div>
        )}
      </div>
    </div>
  );
};
