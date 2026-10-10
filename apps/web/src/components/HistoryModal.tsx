import React from 'react';
import { X, Clock, Ban } from 'lucide-react';
import { JobStatus } from '@printit/shared';

export interface UIJob {
  id: string;
  printerName: string;
  status: JobStatus;
  layout: string;
  copies: number;
  createdAt: string;
}

interface HistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  jobs: UIJob[];
  onCancelJob: (jobId: string) => void;
}

export const HistoryModal: React.FC<HistoryModalProps> = ({
  isOpen,
  onClose,
  jobs,
  onCancelJob,
}) => {
  if (!isOpen) return null;

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(0, 0, 0, 0.75)',
        backdropFilter: 'blur(8px)',
        zIndex: 100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
          width: '100%',
          maxWidth: '520px',
          maxHeight: '80vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Clock size={18} color="var(--accent-blue)" />
            <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Print Queue & History</h3>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
            }}
          >
            <X size={20} />
          </button>
        </div>

        <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {jobs.length === 0 ? (
            <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '24px 0', fontSize: '0.9rem' }}>
              No print jobs yet.
            </p>
          ) : (
            jobs.map((job) => (
              <div
                key={job.id}
                style={{
                  background: 'var(--bg-surface-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                  padding: '12px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>{job.layout}</span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      • {job.copies} {job.copies === 1 ? 'copy' : 'copies'}
                    </span>
                  </div>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                    Target: {job.printerName} • {job.createdAt}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  {/* Status Badge */}
                  <span
                    style={{
                      padding: '3px 8px',
                      borderRadius: 'var(--radius-full)',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      background:
                        job.status === 'printed'
                          ? 'rgba(16, 185, 129, 0.2)'
                          : job.status === 'pending'
                          ? 'rgba(245, 158, 11, 0.2)'
                          : job.status === 'failed'
                          ? 'rgba(244, 63, 94, 0.2)'
                          : 'rgba(59, 130, 246, 0.2)',
                      color:
                        job.status === 'printed'
                          ? 'var(--accent-emerald)'
                          : job.status === 'pending'
                          ? 'var(--accent-amber)'
                          : job.status === 'failed'
                          ? 'var(--accent-rose)'
                          : 'var(--accent-blue)',
                    }}
                  >
                    {job.status}
                  </span>

                  {/* Cancel Button (Available only while job is pending) */}
                  {job.status === 'pending' && (
                    <button
                      type="button"
                      onClick={() => onCancelJob(job.id)}
                      style={{
                        background: 'transparent',
                        border: '1px solid rgba(244, 63, 94, 0.4)',
                        color: 'var(--accent-rose)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '4px 8px',
                        fontSize: '0.75rem',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                      title="Cancel print job before it is claimed"
                    >
                      <Ban size={12} />
                      <span>Cancel</span>
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
