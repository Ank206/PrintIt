import React, { useState } from 'react';
import { X, Printer, CheckCircle, Plus } from 'lucide-react';
import { parseJoinCode } from '@printit/shared';

export interface JoinedPrinter {
  id: string;
  name: string;
  isOnline: boolean;
  isOwner?: boolean;
  joinCode?: string;
  status: 'active' | 'approved' | 'pending';
}

interface JoinPrinterModalProps {
  isOpen: boolean;
  onClose: () => void;
  joinedPrinters: JoinedPrinter[];
  activePrinterId: string;
  onSelectPrinter: (printerId: string) => void;
  onAddPrinter: (code: string) => void;
}

export const JoinPrinterModal: React.FC<JoinPrinterModalProps> = ({
  isOpen,
  onClose,
  joinedPrinters,
  activePrinterId,
  onSelectPrinter,
  onAddPrinter,
}) => {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
    setCode(raw);
    setError(null);
    setSuccess(null);
  };

  const handleJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = code.trim();
    if (!clean) {
      setError('Please enter a join code.');
      return;
    }

    // Check validity with parseJoinCode
    try {
      parseJoinCode(clean);
    } catch {
      setError('Invalid Join Code format. It should be 22 Crockford characters (e.g. 5555-5555-5555-5555-55).');
      return;
    }

    onAddPrinter(clean);
    setSuccess('Join request submitted! You can now send print jobs.');
    setCode('');
    setTimeout(() => {
      setSuccess(null);
    }, 2500);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Printer size={18} color="var(--accent-blue)" />
            <h2 className="modal-title">Printers & Membership</h2>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {/* List of currently joined printers */}
          <div style={{ marginBottom: '20px' }}>
            <span className="control-label" style={{ display: 'block', marginBottom: '8px' }}>
              Your Printers
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {joinedPrinters.map((printer) => {
                const isActive = printer.id === activePrinterId;
                return (
                  <div
                    key={printer.id}
                    onClick={() => onSelectPrinter(printer.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 14px',
                      background: isActive ? 'rgba(59, 130, 246, 0.1)' : 'var(--bg-surface-elevated)',
                      border: isActive ? '1.5px solid var(--accent-blue)' : '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                      cursor: 'pointer',
                      transition: 'all 0.2s ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <div className={`status-dot ${printer.isOnline ? '' : 'offline'}`} />
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                            {printer.name}
                          </span>
                          {printer.isOwner && (
                            <span
                              style={{
                                fontSize: '0.65rem',
                                background: 'rgba(16, 185, 129, 0.15)',
                                color: 'var(--accent-emerald)',
                                padding: '1px 6px',
                                borderRadius: 'var(--radius-full)',
                                fontWeight: 700,
                              }}
                            >
                              Owner
                            </span>
                          )}
                        </div>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          {printer.isOnline ? 'Ready for printing' : 'Offline / Idle'}
                        </span>
                      </div>
                    </div>

                    {isActive ? (
                      <span
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          color: 'var(--accent-blue)',
                          fontSize: '0.8rem',
                          fontWeight: 700,
                        }}
                      >
                        <CheckCircle size={14} /> Active
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                      >
                        Select
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Join New Printer section */}
          <div
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: '16px',
            }}
          >
            <span className="control-label" style={{ display: 'block', marginBottom: '4px' }}>
              Join a New Printer
            </span>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '12px' }}>
              Enter the 22-character join code provided by the printer owner (or generated during daemon setup).
            </p>

            <form onSubmit={handleJoin} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="text"
                  className="form-input"
                  style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}
                  placeholder="e.g. 5555-5555-5555-5555-55"
                  value={code}
                  onChange={handleCodeChange}
                />
                <button
                  type="submit"
                  className="btn-primary"
                  style={{ whiteSpace: 'nowrap', padding: '0 16px' }}
                >
                  <Plus size={16} />
                  <span>Join</span>
                </button>
              </div>

              {error && <span className="form-error-text">{error}</span>}
              {success && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--accent-emerald)', fontSize: '0.8rem', fontWeight: 600 }}>
                  <CheckCircle size={14} />
                  <span>{success}</span>
                </div>
              )}
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};
