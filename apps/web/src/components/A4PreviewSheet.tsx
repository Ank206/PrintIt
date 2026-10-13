import React, { useRef, useState, useEffect } from 'react';
import { Plus, X, RotateCw, Maximize2, Minimize2, Sliders, ZoomIn, ZoomOut } from 'lucide-react';
import { LayoutType, LAYOUT_DEFINITIONS, A4_PAGE } from '@printit/shared';

export interface SlotConfig {
  fitMode: 'cover' | 'contain';
  rotation: number; // 0, 90, 180, 270
  scale?: number; // 0.7 to 3.5
  offsetX?: number; // pan offset X in px
  offsetY?: number; // pan offset Y in px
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

  // Timestamp tracking to completely suppress mobile ghost-clicks when closing edit mode
  const justExitedEditModeRef = useRef<number>(0);

  const exitEditMode = (e?: React.SyntheticEvent | Event) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    justExitedEditModeRef.current = Date.now();
    setActiveMenuSlot(null);
  };

  // Dynamic placement for the 3-option popover menu: floats beside or below active photo (never covering it!)
  const getPopoverPlacementStyle = (slotMm: { xMm: number; yMm: number; widthMm: number; heightMm: number }): React.CSSProperties => {
    const isLeftSide = slotMm.xMm < A4_PAGE.widthMm / 2;
    const isWideSlot = slotMm.widthMm / A4_PAGE.widthMm > 0.65;

    if (isWideSlot) {
      const isTopHalf = slotMm.yMm < A4_PAGE.heightMm / 2;
      return isTopHalf
        ? { top: 'calc(100% + 10px)', left: '50%', transform: 'translateX(-50%)' }
        : { bottom: 'calc(100% + 10px)', top: 'auto', left: '50%', transform: 'translateX(-50%)' };
    }

    if (isLeftSide) {
      return {
        left: 'calc(100% + 10px)',
        top: '50%',
        transform: 'translateY(-50%)',
      };
    } else {
      return {
        right: 'calc(100% + 10px)',
        left: 'auto',
        top: '50%',
        transform: 'translateY(-50%)',
      };
    }
  };

  // Gesture tracking refs for pinch-to-zoom & pan
  const isPinchingRef = useRef<boolean>(false);
  const pinchStartDistRef = useRef<number>(0);
  const pinchStartScaleRef = useRef<number>(1);
  const pinchStartCenterRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pinchStartOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const isDraggingRef = useRef<boolean>(false);
  const touchStartPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStartOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  // Outside click & touch dismissal for the popover
  useEffect(() => {
    if (activeMenuSlot === null) return;
    const handleOutsideClick = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement;
      if (
        !target.closest('.slot-action-popover') &&
        !target.closest('.slot-toolbar-btn') &&
        !target.closest('.photo-slot.active-editing')
      ) {
        exitEditMode(e);
      }
    };
    window.addEventListener('pointerdown', handleOutsideClick);
    return () => {
      window.removeEventListener('pointerdown', handleOutsideClick);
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
    // Guard against ghost-clicks right after dismissing edit mode
    if (Date.now() - justExitedEditModeRef.current < 450) {
      return;
    }
    // If edit mode is active, clicking ANY slot exits edit mode without opening the file dialog
    if (activeMenuSlot !== null) {
      exitEditMode();
      return;
    }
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

  // Touch gesture handlers (Pinch-to-zoom, Pan, and Long-press)
  const handleTouchStart = (slotIndex: number, e: React.TouchEvent) => {
    if (readOnly || !photoPreviews[slotIndex]) return;

    // Check if touch is inside the popover menu or toolbar buttons - let button clicks process!
    const target = e.target as HTMLElement;
    if (target.closest('.slot-action-popover') || target.closest('.slot-toolbar-btn')) {
      return;
    }

    // If an existing menu is open on another slot, touching outside closes it
    if (activeMenuSlot !== null && activeMenuSlot !== slotIndex) {
      setActiveMenuSlot(null);
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      return;
    }

    const isCurrentActive = activeMenuSlot === slotIndex;
    const config = slotConfigs[slotIndex] || { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 };

    if (e.touches.length === 2 && isCurrentActive) {
      // 2-finger pinch gesture ONLY allowed when in active Photo Edit Mode
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      isPinchingRef.current = true;
      isDraggingRef.current = false;
      pinchStartDistRef.current = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchStartScaleRef.current = config.scale ?? 1;
      pinchStartCenterRef.current = {
        x: (e.touches[0].clientX + e.touches[1].clientX) / 2,
        y: (e.touches[0].clientY + e.touches[1].clientY) / 2,
      };
      pinchStartOffsetRef.current = {
        x: config.offsetX ?? 0,
        y: config.offsetY ?? 0,
      };
      return;
    }

    if (e.touches.length === 1) {
      isPinchingRef.current = false;
      isDraggingRef.current = false;
      touchStartPosRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      dragStartOffsetRef.current = { x: config.offsetX ?? 0, y: config.offsetY ?? 0 };

      if (!isCurrentActive) {
        // Start long press timer (450ms) to open options menu and enter Edit Mode
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = setTimeout(() => {
          if (!isDraggingRef.current && !isPinchingRef.current) {
            setActiveMenuSlot(slotIndex);
          }
        }, 450);
      }
    }
  };

  const handleTouchMove = (slotIndex: number, e: React.TouchEvent) => {
    if (readOnly || !photoPreviews[slotIndex]) return;

    const target = e.target as HTMLElement;
    if (
      target.closest?.('.slot-action-popover') ||
      target.closest?.('.slot-toolbar-btn')
    ) {
      return;
    }

    const isCurrentActive = activeMenuSlot === slotIndex;

    if (e.touches.length === 2 && isPinchingRef.current && isCurrentActive) {
      // Pinching to zoom inside active editing mode
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      const currentDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );

      if (pinchStartDistRef.current > 0) {
        const factor = currentDist / pinchStartDistRef.current;
        const newScale = Math.min(3.5, Math.max(0.7, pinchStartScaleRef.current * factor));

        const currentCenter = {
          x: (e.touches[0].clientX + e.touches[1].clientX) / 2,
          y: (e.touches[0].clientY + e.touches[1].clientY) / 2,
        };
        const dx = currentCenter.x - pinchStartCenterRef.current.x;
        const dy = currentCenter.y - pinchStartCenterRef.current.y;

        onUpdateSlotConfig(slotIndex, {
          scale: Number(newScale.toFixed(2)),
          offsetX: Math.round(pinchStartOffsetRef.current.x + dx),
          offsetY: Math.round(pinchStartOffsetRef.current.y + dy),
        });
      }
      return;
    }

    if (e.touches.length === 1) {
      const dx = e.touches[0].clientX - touchStartPosRef.current.x;
      const dy = e.touches[0].clientY - touchStartPosRef.current.y;
      const distance = Math.hypot(dx, dy);

      if (distance > 8) {
        // Finger moved > 8px before long press completed -> cancel timer immediately to allow normal page scrolling!
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        isDraggingRef.current = true;
      }

      // Pan image ONLY if in active edit mode AND scale > 1.05
      if (isCurrentActive && isDraggingRef.current) {
        const currentScale = slotConfigs[slotIndex]?.scale ?? 1;
        if (currentScale > 1.05) {
          onUpdateSlotConfig(slotIndex, {
            offsetX: Math.round(dragStartOffsetRef.current.x + dx),
            offsetY: Math.round(dragStartOffsetRef.current.y + dy),
          });
        }
      }
    }
  };

  const handleTouchEnd = () => {
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    isPinchingRef.current = false;
    isDraggingRef.current = false;
  };

  // Mouse handlers for desktop panning & long-press
  const handleMouseDown = (slotIndex: number, e: React.MouseEvent) => {
    if (readOnly || !photoPreviews[slotIndex]) return;

    const target = e.target as HTMLElement;
    if (
      target.closest?.('.slot-action-popover') ||
      target.closest?.('.slot-toolbar-btn')
    ) {
      return;
    }

    if (activeMenuSlot !== null && activeMenuSlot !== slotIndex) {
      setActiveMenuSlot(null);
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      return;
    }

    const isCurrentActive = activeMenuSlot === slotIndex;
    const config = slotConfigs[slotIndex] || { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 };
    touchStartPosRef.current = { x: e.clientX, y: e.clientY };
    dragStartOffsetRef.current = { x: config.offsetX ?? 0, y: config.offsetY ?? 0 };
    isDraggingRef.current = false;

    if (!isCurrentActive) {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = setTimeout(() => {
        if (!isDraggingRef.current) {
          setActiveMenuSlot(slotIndex);
        }
      }, 450);
    }
  };

  const handleMouseMove = (slotIndex: number, e: React.MouseEvent) => {
    if (readOnly || !photoPreviews[slotIndex]) return;

    const target = e.target as HTMLElement;
    if (
      target.closest?.('.slot-action-popover') ||
      target.closest?.('.slot-toolbar-btn')
    ) {
      return;
    }

    const isCurrentActive = activeMenuSlot === slotIndex;

    if (e.buttons === 1) {
      const dx = e.clientX - touchStartPosRef.current.x;
      const dy = e.clientY - touchStartPosRef.current.y;
      if (Math.hypot(dx, dy) > 8) {
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        isDraggingRef.current = true;
      }
      if (isCurrentActive && isDraggingRef.current) {
        const currentScale = slotConfigs[slotIndex]?.scale ?? 1;
        if (currentScale > 1.05) {
          onUpdateSlotConfig(slotIndex, {
            offsetX: Math.round(dragStartOffsetRef.current.x + dx),
            offsetY: Math.round(dragStartOffsetRef.current.y + dy),
          });
        }
      }
    }
  };

  const handleMouseUp = () => {
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    isDraggingRef.current = false;
  };

  const handleRotate = (slotIndex: number) => {
    const currentRot = slotConfigs[slotIndex]?.rotation || 0;
    const nextRot = (currentRot + 90) % 360;
    onUpdateSlotConfig(slotIndex, { rotation: nextRot });
  };

  const handleSetFitMode = (slotIndex: number, fitMode: 'cover' | 'contain') => {
    onUpdateSlotConfig(slotIndex, {
      fitMode,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
    });
  };

  const handleAdjustZoom = (slotIndex: number, delta: number) => {
    const currentScale = slotConfigs[slotIndex]?.scale ?? 1;
    const newScale = Math.min(3.5, Math.max(0.7, Number((currentScale + delta).toFixed(2))));
    onUpdateSlotConfig(slotIndex, { scale: newScale });
  };

  return (
    <div className="preview-container">
      <div className="preview-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flexWrap: 'wrap' }}>
          <span className="preview-title" style={{ fontSize: 'clamp(0.75rem, 2.5vw, 0.88rem)' }}>
            Preview • A4 (210×297mm)
          </span>
          <span className={`preview-mode-tag ${color ? 'color' : 'bw'}`}>
            {color ? 'Color' : 'B&W'}
          </span>
        </div>
        <span style={{ fontSize: 'clamp(0.68rem, 2vw, 0.75rem)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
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
          {/* Full-sheet backdrop blur covering unselected slots and sheet when in edit mode */}
          {!readOnly && activeMenuSlot !== null && (
            <div
              className="sheet-edit-backdrop"
              onPointerDown={(e) => {
                exitEditMode(e);
              }}
              onClick={(e) => {
                exitEditMode(e);
              }}
              aria-label="Exit edit mode"
            />
          )}

          {layoutDef.slots.map((slot) => {
            const previewUrl = photoPreviews[slot.slotIndex];
            const config = slotConfigs[slot.slotIndex] || { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 };
            const isMenuOpen = activeMenuSlot === slot.slotIndex;
            const scale = config.scale ?? 1;
            const offsetX = config.offsetX ?? 0;
            const offsetY = config.offsetY ?? 0;

            // Calculate percentage position based on millimeter definitions
            const leftPct = (slot.xMm / A4_PAGE.widthMm) * 100;
            const topPct = (slot.yMm / A4_PAGE.heightMm) * 100;
            const widthPct = (slot.widthMm / A4_PAGE.widthMm) * 100;
            const heightPct = (slot.heightMm / A4_PAGE.heightMm) * 100;

            return (
              <div
                key={slot.slotIndex}
                data-slot-index={slot.slotIndex}
                className={`photo-slot ${previewUrl ? 'has-image' : ''} ${isMenuOpen ? 'active-editing' : ''}`}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                  touchAction: isMenuOpen ? 'none' : 'pan-y', // Pan-y allows native vertical page scrolling; none restricts to edit mode
                  zIndex: isMenuOpen ? 30 : 1, // Elevated above the blur backdrop (z-index 20)
                }}
                onClick={(e) => {
                  if (activeMenuSlot !== null || Date.now() - justExitedEditModeRef.current < 450) {
                    e.preventDefault();
                    e.stopPropagation();
                    exitEditMode(e);
                    return;
                  }
                  if (!previewUrl) {
                    handleSlotClick(slot.slotIndex);
                  }
                }}
                onContextMenu={(e) => previewUrl && e.preventDefault()}
                onTouchStart={(e) => handleTouchStart(slot.slotIndex, e)}
                onTouchMove={(e) => handleTouchMove(slot.slotIndex, e)}
                onTouchEnd={handleTouchEnd}
                onMouseDown={(e) => handleMouseDown(slot.slotIndex, e)}
                onMouseMove={(e) => handleMouseMove(slot.slotIndex, e)}
                onMouseUp={handleMouseUp}
              >
                {previewUrl ? (
                  <>
                    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', borderRadius: 'inherit' }}>
                      <img
                        src={previewUrl}
                        alt={`Slot ${slot.slotIndex + 1}`}
                        className="slot-image-preview"
                        draggable={false}
                        style={{
                          objectFit: config.fitMode,
                          transform: `translate3d(${offsetX}px, ${offsetY}px, 0) rotate(${config.rotation}deg) scale(${scale})`,
                          transformOrigin: 'center center',
                          filter: !color ? 'grayscale(100%) contrast(1.08)' : 'none',
                          transition: isPinchingRef.current || isDraggingRef.current ? 'none' : 'transform 0.2s ease',
                          pointerEvents: 'none', // Touch is captured by the parent slot container
                        }}
                      />

                      {!readOnly && (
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
                              exitEditMode();
                            }}
                            className="slot-toolbar-btn slot-toolbar-btn-danger"
                            title="Remove Photo"
                          >
                            <X size={13} />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Wireframe Floating 3-Option Popover Menu (sharp focus beside/below active photo) */}
                    {!readOnly && isMenuOpen && (
                      <div
                        className="slot-action-popover"
                        style={getPopoverPlacementStyle(slot)}
                        onTouchStart={(e) => e.stopPropagation()}
                        onTouchMove={(e) => e.stopPropagation()}
                        onTouchEnd={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                        onPointerMove={(e) => e.stopPropagation()}
                        onPointerUp={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                        onMouseMove={(e) => e.stopPropagation()}
                        onMouseUp={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className={`slot-menu-btn ${config.fitMode === 'cover' && scale === 1 ? 'active' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSetFitMode(slot.slotIndex, 'cover');
                            exitEditMode();
                          }}
                        >
                          <Maximize2 size={13} />
                          <span>Fit to Border</span>
                        </button>

                        <button
                          type="button"
                          className={`slot-menu-btn ${config.fitMode === 'contain' && scale === 1 ? 'active' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSetFitMode(slot.slotIndex, 'contain');
                            exitEditMode();
                          }}
                        >
                          <Minimize2 size={13} />
                          <span>Fit to Center</span>
                        </button>

                        <button
                          type="button"
                          className="slot-menu-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRotate(slot.slotIndex);
                          }}
                        >
                          <RotateCw size={13} />
                          <span>Rotate 90 ({config.rotation}°)</span>
                        </button>

                        {/* Direct Precision Zoom Controls */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '5px 8px',
                            borderTop: '1px solid rgba(255, 255, 255, 0.1)',
                            marginTop: '2px',
                            gap: '6px',
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onTouchStart={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ padding: '3px 8px', borderRadius: 'var(--radius-sm)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAdjustZoom(slot.slotIndex, -0.2);
                            }}
                            title="Zoom Out"
                          >
                            <ZoomOut size={13} />
                          </button>
                          <span style={{ fontSize: '0.72rem', fontWeight: 600 }}>
                            Zoom {Math.round(scale * 100)}%
                          </span>
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ padding: '3px 8px', borderRadius: 'var(--radius-sm)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAdjustZoom(slot.slotIndex, 0.2);
                            }}
                            title="Zoom In"
                          >
                            <ZoomIn size={13} />
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="slot-add-placeholder" style={{ padding: '4px', textAlign: 'center' }}>
                    <div
                      style={{
                        width: 'clamp(22px, 5.5vw, 34px)',
                        height: 'clamp(22px, 5.5vw, 34px)',
                        borderRadius: '50%',
                        background: 'var(--placeholder-circle-bg, #e2e8f0)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--placeholder-circle-fg, #475569)',
                        margin: '0 auto',
                      }}
                    >
                      <Plus size={16} />
                    </div>
                    <span style={{ fontSize: 'clamp(0.65rem, 2vw, 0.8rem)', lineHeight: 1.1 }}>Add Photo</span>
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
