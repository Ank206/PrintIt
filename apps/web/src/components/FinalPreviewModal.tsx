import React from 'react';
import { X, Printer, Shield, ArrowLeft, CheckCircle2, Loader2 } from 'lucide-react';
import { LayoutType, PrintQuality } from '@printit/shared';
import { A4PreviewSheet, SlotConfig } from './A4PreviewSheet.js';
import { PdfCanvasPreview } from './PdfCanvasPreview.js';

interface FinalPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  activeTab: 'photos' | 'documents';
  layout: LayoutType;
  photoPreviews: (string | null)[];
  slotConfigs: SlotConfig[];
  documentFile: File | null;
  copies: number;
  color: boolean;
  quality: PrintQuality;
  includeNameStamp: boolean;
  displayName: string;
  phone?: string | null;
  printerName: string;
  isSubmitting: boolean;
  errorMessage?: string | null;
}

export const FinalPreviewModal: React.FC<FinalPreviewModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  activeTab,
  layout,
  photoPreviews,
  slotConfigs,
  documentFile,
  copies,
  color,
  quality,
  includeNameStamp,
  displayName,
  phone,
  printerName,
  isSubmitting,
  errorMessage,
}) => {
  if (!isOpen) return null;

  const photoCount = photoPreviews.filter((p) => p !== null).length;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: '620px', maxHeight: '92dvh' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Printer size={18} color="var(--accent-emerald)" />
            <h2 className="modal-title">Final Print Confirmation</h2>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} disabled={isSubmitting}>
            <X size={18} />
          </button>
        </div>

        {/* Modal Body with Scroll */}
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            Please review your final sheet layout below. If you need to make changes, tap <strong>Back to Edit</strong>.
          </p>

          {/* Read-Only Preview of the Final Output */}
          <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0' }}>
            {activeTab === 'photos' ? (
              <div style={{ width: '100%', maxWidth: '320px' }}>
                <A4PreviewSheet
                  layout={layout}
                  photoPreviews={photoPreviews}
                  onPhotoSelected={() => {}}
                  onPhotoRemoved={() => {}}
                  includeNameStamp={includeNameStamp}
                  displayName={displayName}
                  phone={phone}
                  color={color}
                  slotConfigs={slotConfigs}
                  onUpdateSlotConfig={() => {}}
                  readOnly={true}
                />
              </div>
            ) : (
              <div style={{ width: '100%', maxWidth: '360px' }}>
                <PdfCanvasPreview file={documentFile} maxHeight="360px" />
              </div>
            )}
          </div>

          {/* Job Specifications Summary Card */}
          <div
            style={{
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: '12px 14px',
              display: 'grid',
              gridTemplateColumns: 'repeat(2, 1fr)',
              gap: '10px',
              fontSize: '0.8rem',
            }}
          >
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block' }}>Destination:</span>
              <strong style={{ color: 'var(--text-primary)' }}>{printerName}</strong>
            </div>

            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block' }}>Layout / Content:</span>
              <strong style={{ color: 'var(--text-primary)' }}>
                {activeTab === 'photos' ? `${layout} (${photoCount} photos)` : 'PDF Document'}
              </strong>
            </div>

            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block' }}>Copies:</span>
              <strong style={{ color: 'var(--text-primary)' }}>
                {copies} {copies === 1 ? 'Sheet' : 'Sheets'}
              </strong>
            </div>

            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block' }}>Color & Quality:</span>
              <strong style={{ color: 'var(--text-primary)' }}>
                {color ? 'Full Color' : 'Grayscale'} • {quality}
              </strong>
            </div>
          </div>

          {/* Security Assurance */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.72rem', color: 'var(--accent-emerald)' }}>
            <Shield size={12} />
            <span>Encrypted client-side before submission. Decrypted exclusively in printer RAM.</span>
          </div>

          {/* Visible Submission Error Alert */}
          {errorMessage && (
            <div
              style={{
                background: 'rgba(239, 68, 68, 0.15)',
                border: '1px solid rgba(239, 68, 68, 0.4)',
                borderRadius: '8px',
                padding: '10px 14px',
                color: '#fca5a5',
                fontSize: '0.82rem',
                lineHeight: 1.4,
              }}
            >
              <strong style={{ display: 'block', color: '#f87171', marginBottom: '2px' }}>
                Print Submission Failed
              </strong>
              {errorMessage}
            </div>
          )}

          {/* Action Buttons */}
          <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
            <button
              type="button"
              className="btn-ghost"
              onClick={onClose}
              disabled={isSubmitting}
              style={{ flex: 1, padding: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
            >
              <ArrowLeft size={16} />
              <span>Back to Edit</span>
            </button>

            <button
              type="button"
              className="btn-primary"
              onClick={onConfirm}
              disabled={isSubmitting}
              style={{ flex: 1.3, padding: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={18} className="animate-spin" />
                  <span>Encrypting & Printing...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={18} />
                  <span>Confirm & Print</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
