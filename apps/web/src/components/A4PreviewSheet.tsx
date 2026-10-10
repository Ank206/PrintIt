import React, { useRef } from 'react';
import { Plus, X } from 'lucide-react';
import { LayoutType, LAYOUT_DEFINITIONS, A4_PAGE } from '@printit/shared';

interface A4PreviewSheetProps {
  layout: LayoutType;
  photoPreviews: (string | null)[];
  onPhotoSelected: (slotIndex: number, file: File) => void;
  onPhotoRemoved: (slotIndex: number) => void;
  includeNameStamp: boolean;
  displayName: string;
  phone?: string | null;
  color: boolean;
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
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeSlotRef = useRef<number>(0);

  const layoutDef = LAYOUT_DEFINITIONS[layout];
  const currentDateStr = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const handleSlotClick = (slotIndex: number) => {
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

  return (
    <div className="preview-container">
      <div className="preview-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="preview-title">Preview • A4 Sheet (210×297mm)</span>
          <span className={`preview-mode-tag ${color ? 'color' : 'bw'}`}>
            {color ? 'Full Color' : 'B&W (Grayscale)'}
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
              >
                {previewUrl ? (
                  <div style={{ position: 'relative', width: '100%', height: '100%' }}>
                    <img
                      src={previewUrl}
                      alt={`Slot ${slot.slotIndex + 1}`}
                      className="slot-image-preview"
                      style={{
                        filter: !color ? 'grayscale(100%) contrast(1.08)' : 'none',
                        transition: 'filter 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                      }}
                    />
                    {/* Remove photo button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPhotoRemoved(slot.slotIndex);
                      }}
                      style={{
                        position: 'absolute',
                        top: '6px',
                        right: '6px',
                        background: 'rgba(0, 0, 0, 0.65)',
                        border: 'none',
                        borderRadius: '50%',
                        width: '24px',
                        height: '24px',
                        color: 'white',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 2,
                      }}
                      title="Remove Photo"
                    >
                      <X size={14} />
                    </button>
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
