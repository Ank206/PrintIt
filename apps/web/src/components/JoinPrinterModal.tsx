import React, { useState } from 'react';
import { X, Printer, CheckCircle, Plus, ShieldCheck, Copy, Check, Radio } from 'lucide-react';
import { parseJoinCode } from '@printit/shared';
import {
  getPairingInfo,
  approvePairing,
  requestJoinPrinter,
  PairingInfo,
} from '../services/supabaseClient';
import { safeRandomUUID } from '../utils/uuid';

export interface JoinedPrinter {
  id: string;
  name: string;
  isOnline: boolean;
  isOwner?: boolean;
  joinCode?: string;
  fingerprint?: string;
  publicKey?: string;
  status: 'active' | 'approved' | 'pending';
}

interface JoinPrinterModalProps {
  isOpen: boolean;
  onClose: () => void;
  joinedPrinters: JoinedPrinter[];
  activePrinterId: string;
  onSelectPrinter: (printerId: string) => void;
  onAddPrinter: (code: string) => void;
  onRegisterOwnedPrinter?: (printer: JoinedPrinter) => void;
}

export const JoinPrinterModal: React.FC<JoinPrinterModalProps> = ({
  isOpen,
  onClose,
  joinedPrinters,
  activePrinterId,
  onSelectPrinter,
  onAddPrinter,
  onRegisterOwnedPrinter,
}) => {
  const [activeTab, setActiveTab] = useState<'join' | 'pair'>('join');

  // Join Code Tab State (22 chars)
  const [code, setCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinSuccess, setJoinSuccess] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);

  // Pairing Tab State (8 chars - Owner Device Flow)
  const [userCode, setUserCode] = useState('');
  const [pairingInfo, setPairingInfo] = useState<PairingInfo | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [pairingSuccess, setPairingSuccess] = useState<string | null>(null);
  const [isCheckingPairing, setIsCheckingPairing] = useState(false);
  const [isApprovingPairing, setIsApprovingPairing] = useState(false);

  // Copy join code state
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!isOpen) return null;

  // ---------------- Join Code Handlers ----------------
  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
    setCode(raw);
    setJoinError(null);
    setJoinSuccess(null);
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = code.trim();
    if (!clean) {
      setJoinError('Please enter a join code.');
      return;
    }

    try {
      parseJoinCode(clean);
    } catch {
      setJoinError('Invalid Join Code format. It should be 22 Crockford characters (e.g. 5555-5555-5555-5555-55).');
      return;
    }

    setIsJoining(true);
    setJoinError(null);
    try {
      const res = await requestJoinPrinter(clean);
      if (res.success) {
        onAddPrinter(clean);
        setJoinSuccess(res.message || 'Join request processed successfully!');
        setCode('');
        setTimeout(() => setJoinSuccess(null), 3500);
      }
    } catch (err: any) {
      setJoinError(err?.message || 'Failed to request printer access.');
    } finally {
      setIsJoining(false);
    }
  };

  // ---------------- Device Pairing Handlers (Owner) ----------------
  const handleUserCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
    setUserCode(raw);
    setPairingError(null);
    setPairingSuccess(null);
    setPairingInfo(null);
  };

  const handleCheckPairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = userCode.replace(/[-\s]/g, '').trim();
    if (clean.length !== 8) {
      setPairingError('Pairing code must be exactly 8 characters (e.g. K7QM-2XPD).');
      return;
    }

    setIsCheckingPairing(true);
    setPairingError(null);
    try {
      const info = await getPairingInfo(clean);
      setPairingInfo(info);
    } catch (err: any) {
      setPairingError(err?.message || 'Pairing code not found or expired.');
    } finally {
      setIsCheckingPairing(false);
    }
  };

  const handleApproveDevice = async () => {
    const clean = userCode.replace(/[-\s]/g, '').trim();
    setIsApprovingPairing(true);
    setPairingError(null);
    try {
      await approvePairing(clean);
      setPairingSuccess(
        'Pairing approved on web! Switch to your terminal and press [y] to complete confirmation.'
      );

      // Register new owned printer in UI
      if (pairingInfo) {
        const newPrinter: JoinedPrinter = {
          id: safeRandomUUID(),
          name: pairingInfo.printer_name || 'Epson L380',
          isOnline: true,
          isOwner: true,
          fingerprint: pairingInfo.fingerprint,
          status: 'active',
        };
        onRegisterOwnedPrinter?.(newPrinter);
      }
    } catch (err: any) {
      setPairingError(err?.message || 'Failed to approve pairing.');
    } finally {
      setIsApprovingPairing(false);
    }
  };

  const handleCopyCode = (id: string, text?: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2500);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: '480px' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Printer size={18} color="var(--accent-blue)" />
            <h2 className="modal-title">Printers & Devices</h2>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {/* Active Printers List */}
          <div style={{ marginBottom: '18px' }}>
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
                      flexDirection: 'column',
                      gap: '6px',
                      padding: '10px 14px',
                      background: isActive ? 'rgba(59, 130, 246, 0.08)' : 'var(--bg-surface-elevated)',
                      border: isActive ? '1.5px solid var(--accent-blue)' : '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                      cursor: 'pointer',
                      transition: 'all 0.2s ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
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

                    {/* Owner Join Code Share Bar */}
                    {printer.isOwner && printer.joinCode && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          background: 'rgba(0, 0, 0, 0.03)',
                          borderRadius: 'var(--radius-sm)',
                          fontSize: '0.74rem',
                          marginTop: '2px',
                        }}
                      >
                        <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                          Share: {printer.joinCode}
                        </span>
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => handleCopyCode(printer.id, printer.joinCode)}
                          style={{ padding: '2px 6px', fontSize: '0.7rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                        >
                          {copiedId === printer.id ? <Check size={12} color="var(--accent-emerald)" /> : <Copy size={12} />}
                          <span>{copiedId === printer.id ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Action Tabs: Join vs Pair */}
          <div
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: '14px',
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '6px',
                background: 'var(--bg-surface-elevated)',
                padding: '3px',
                borderRadius: 'var(--radius-md)',
                marginBottom: '14px',
              }}
            >
              <button
                type="button"
                onClick={() => setActiveTab('join')}
                style={{
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  border: 'none',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: activeTab === 'join' ? 'var(--bg-surface)' : 'transparent',
                  color: activeTab === 'join' ? 'var(--text-primary)' : 'var(--text-muted)',
                  boxShadow: activeTab === 'join' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                  transition: 'all 0.2s ease',
                }}
              >
                Join with Code
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('pair')}
                style={{
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  border: 'none',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: activeTab === 'pair' ? 'var(--bg-surface)' : 'transparent',
                  color: activeTab === 'pair' ? 'var(--accent-blue)' : 'var(--text-muted)',
                  boxShadow: activeTab === 'pair' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                  transition: 'all 0.2s ease',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '5px',
                }}
              >
                <Radio size={14} />
                <span>Pair Daemon (Owner)</span>
              </button>
            </div>

            {/* TAB 1: JOIN WITH 22-CHAR JOIN CODE */}
            {activeTab === 'join' && (
              <div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '10px' }}>
                  Enter the 22-character join code provided by the printer owner to request print access.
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
                      disabled={isJoining}
                    />
                    <button
                      type="submit"
                      className="btn-primary"
                      disabled={isJoining}
                      style={{ whiteSpace: 'nowrap', padding: '0 16px' }}
                    >
                      <Plus size={16} />
                      <span>{isJoining ? 'Joining...' : 'Join'}</span>
                    </button>
                  </div>

                  {joinError && <span className="form-error-text">{joinError}</span>}
                  {joinSuccess && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--accent-emerald)', fontSize: '0.8rem', fontWeight: 600 }}>
                      <CheckCircle size={14} />
                      <span>{joinSuccess}</span>
                    </div>
                  )}
                </form>
              </div>
            )}

            {/* TAB 2: PAIR DEVICE (OWNER RFC 8628) */}
            {activeTab === 'pair' && (
              <div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '10px' }}>
                  Enter the 8-character pairing code shown in your Linux daemon terminal (<code>printit_daemon.setup</code>).
                </p>

                <form onSubmit={handleCheckPairingCode} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="text"
                      className="form-input"
                      style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9rem', letterSpacing: '1px' }}
                      placeholder="e.g. K7QM-2XPD"
                      maxLength={9}
                      value={userCode}
                      onChange={handleUserCodeChange}
                      disabled={isCheckingPairing || isApprovingPairing}
                    />
                    <button
                      type="submit"
                      className="btn-primary"
                      disabled={isCheckingPairing || isApprovingPairing}
                      style={{ whiteSpace: 'nowrap', padding: '0 14px' }}
                    >
                      <span>{isCheckingPairing ? 'Checking...' : 'Check Code'}</span>
                    </button>
                  </div>

                  {/* Device Info Card upon code match */}
                  {pairingInfo && (
                    <div
                      style={{
                        padding: '12px',
                        background: 'rgba(59, 130, 246, 0.05)',
                        border: '1.5px solid var(--accent-blue)',
                        borderRadius: 'var(--radius-md)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontWeight: 700, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                          {pairingInfo.printer_name}
                        </span>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          {pairingInfo.model}
                        </span>
                      </div>

                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        Key Fingerprint:{' '}
                        <code style={{ color: 'var(--accent-blue)', fontWeight: 700 }}>
                          {pairingInfo.fingerprint}
                        </code>
                      </div>

                      <div
                        style={{
                          fontSize: '0.72rem',
                          color: 'var(--text-secondary)',
                          background: 'rgba(0,0,0,0.03)',
                          padding: '6px 8px',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        Verify this 10-character fingerprint matches the one displayed in your terminal before approving.
                      </div>

                      <button
                        type="button"
                        className="btn-primary"
                        onClick={handleApproveDevice}
                        disabled={isApprovingPairing}
                        style={{
                          width: '100%',
                          marginTop: '4px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px',
                        }}
                      >
                        <ShieldCheck size={16} />
                        <span>{isApprovingPairing ? 'Approving...' : 'Approve & Pair Printer'}</span>
                      </button>
                    </div>
                  )}

                  {pairingError && <span className="form-error-text">{pairingError}</span>}
                  {pairingSuccess && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '8px',
                        color: 'var(--accent-emerald)',
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        background: 'rgba(16, 185, 129, 0.08)',
                        padding: '10px 12px',
                        borderRadius: 'var(--radius-md)',
                      }}
                    >
                      <CheckCircle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                      <span>{pairingSuccess}</span>
                    </div>
                  )}
                </form>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
