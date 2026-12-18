import React, { useState, useEffect } from 'react';
import {
  X,
  Printer,
  CheckCircle,
  Plus,
  ShieldCheck,
  ShieldAlert,
  Copy,
  Check,
  Radio,
  Users,
  UserCheck,
  UserX,
} from 'lucide-react';
import { parseJoinCode, normalizeCrockford, formatFingerprint } from '@printit/shared';
import {
  getPairingInfo,
  approvePairing,
  requestJoinPrinter,
  fetchPrinterMembers,
  approveMember,
  rejectMember,
  removeMember,
  isSupabaseConfigured,
  PairingInfo,
  PrinterMemberItem,
} from '../services/supabaseClient.js';
import { verifyAndPinPrinterKey } from '../utils/keyPinning.js';
import { safeRandomUUID } from '../utils/uuid.js';

export interface JoinedPrinter {
  id: string;
  name: string;
  isOnline: boolean;
  isOwner?: boolean;
  joinCode?: string;
  fingerprint?: string;
  publicKey?: string;
  keyVersion?: number;
  status: 'active' | 'approved' | 'pending';
  trustStatus?: 'verified' | 'unpinned' | 'mismatch';
  trustMessage?: string;
}

interface JoinPrinterModalProps {
  isOpen: boolean;
  onClose: () => void;
  joinedPrinters: JoinedPrinter[];
  activePrinterId: string;
  currentUserId?: string | null;
  onSelectPrinter: (printerId: string) => void;
  onAddPrinter: (code: string, joinedInfo?: { id: string; name: string; publicKey?: string; fingerprint?: string; status: 'active' | 'pending' }) => void;
  onRegisterOwnedPrinter?: (printer: JoinedPrinter) => void;
  onRefreshPrinters?: () => Promise<void> | void;
}

export const JoinPrinterModal: React.FC<JoinPrinterModalProps> = ({
  isOpen,
  onClose,
  joinedPrinters,
  activePrinterId,
  currentUserId,
  onSelectPrinter,
  onAddPrinter,
  onRegisterOwnedPrinter,
  onRefreshPrinters,
}) => {
  const [activeTab, setActiveTab] = useState<'join' | 'pair'>('join');

  // Join Code Tab State (28 chars)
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

  // Per-device key verification state (for unpinned new device)
  const [verifyPrinterId, setVerifyPrinterId] = useState<string | null>(null);
  const [verifyInput, setVerifyInput] = useState('');
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Owner Member Management State
  const [managedPrinterId, setManagedPrinterId] = useState<string | null>(null);
  const [members, setMembers] = useState<PrinterMemberItem[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setVerifyPrinterId(null);
      setVerifyInput('');
      setVerifyError(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  // ---------------- Join Code Handlers (28 chars) ----------------
  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9-\s]/g, '');
    setCode(raw);
    setJoinError(null);
    setJoinSuccess(null);
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = code.trim();
    if (!clean) {
      setJoinError('Please enter a 28-character join code.');
      return;
    }

    let parsed;
    try {
      parsed = parseJoinCode(clean);
    } catch {
      setJoinError(
        'Invalid Join Code format. Expected 28 Crockford characters (e.g. 7K9M-2XP4-W6NB-VHWK-9YCJ-9ENZ-T5G8).'
      );
      return;
    }

    setIsJoining(true);
    setJoinError(null);
    try {
      const res = await requestJoinPrinter(parsed.formatted);
      if (res.success) {
        onAddPrinter(parsed.formatted, {
          id: res.printer_id,
          name: res.printer_name,
          publicKey: res.public_key,
          fingerprint: res.key_fingerprint || parsed.fingerprintPart,
          status: res.status === 'already_active' || res.status === 'mock_joined' ? 'active' : 'pending',
        });
        setJoinSuccess(res.message || 'Join request processed and fingerprint verified!');
        setCode('');
        await onRefreshPrinters?.();
        setTimeout(() => setJoinSuccess(null), 4500);
      }
    } catch (err: any) {
      setJoinError(err?.message || 'Failed to request printer access.');
    } finally {
      setIsJoining(false);
    }
  };

  // ---------------- Per-Device Verification Handler ----------------
  const handleVerifyDeviceKey = async (printer: JoinedPrinter) => {
    if (!printer.publicKey) {
      setVerifyError('Printer public key not loaded yet.');
      return;
    }

    const clean = normalizeCrockford(verifyInput);
    let expectedFp = clean;
    if (clean.length === 28) {
      try {
        expectedFp = parseJoinCode(clean).fingerprintPart;
      } catch {
        setVerifyError('Invalid 28-character join code.');
        return;
      }
    } else if (clean.length !== 16) {
      setVerifyError('Enter the 16-character fingerprint or full 28-character join code.');
      return;
    }

    const ok = await verifyAndPinPrinterKey(currentUserId, printer.id, printer.publicKey, expectedFp);
    if (!ok) {
      setVerifyError('Fingerprint mismatch! Do not print to this device until verified with the owner.');
      return;
    }

    setVerifyPrinterId(null);
    setVerifyInput('');
    setVerifyError(null);
    await onRefreshPrinters?.();
  };

  // ---------------- Owner Member Management Handlers ----------------
  const loadMembers = async (printerId: string) => {
    if (managedPrinterId === printerId) {
      setManagedPrinterId(null);
      return;
    }
    setManagedPrinterId(printerId);
    setMembersLoading(true);
    setMembersError(null);
    try {
      const list = await fetchPrinterMembers(printerId);
      setMembers(list);
    } catch (err: any) {
      setMembersError(err?.message || 'Failed to load members.');
    } finally {
      setMembersLoading(false);
    }
  };

  const handleMemberDecision = async (
    printerId: string,
    membershipId: string,
    action: 'approve' | 'reject' | 'remove'
  ) => {
    setMembersError(null);
    try {
      if (action === 'approve') await approveMember(membershipId);
      else if (action === 'reject') await rejectMember(membershipId);
      else await removeMember(membershipId);

      const refreshed = await fetchPrinterMembers(printerId);
      setMembers(refreshed);
    } catch (err: any) {
      setMembersError(err?.message || 'Action failed.');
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
    const clean = normalizeCrockford(userCode);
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
    const clean = normalizeCrockford(userCode);
    setIsApprovingPairing(true);
    setPairingError(null);
    try {
      await approvePairing(clean);
      setPairingSuccess(
        'Pairing approved on web! Switch to your terminal and press [y] to complete confirmation.'
      );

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
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2500);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: '500px' }} onClick={(e) => e.stopPropagation()}>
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
                const needsDeviceVerify =
                  isSupabaseConfigured &&
                  printer.publicKey &&
                  (printer.trustStatus === 'unpinned' || printer.trustStatus === 'mismatch');

                return (
                  <div
                    key={printer.id}
                    onClick={() => onSelectPrinter(printer.id)}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                      padding: '10px 14px',
                      background: isActive ? 'rgba(59, 130, 246, 0.08)' : 'var(--bg-surface-elevated)',
                      border:
                        printer.trustStatus === 'mismatch'
                          ? '1.5px solid var(--accent-rose)'
                          : isActive
                            ? '1.5px solid var(--accent-blue)'
                            : '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                      cursor: 'pointer',
                      transition: 'all 0.2s ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div className={`status-dot ${printer.isOnline ? '' : 'offline'}`} />
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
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
                            {printer.trustStatus === 'verified' && (
                              <span
                                style={{
                                  fontSize: '0.65rem',
                                  background: 'rgba(59, 130, 246, 0.15)',
                                  color: 'var(--accent-blue)',
                                  padding: '1px 6px',
                                  borderRadius: 'var(--radius-full)',
                                  fontWeight: 700,
                                }}
                              >
                                Key Pinned
                              </span>
                            )}
                          </div>
                          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                            {printer.status === 'pending'
                              ? 'Pending owner approval'
                              : printer.isOnline
                                ? 'Ready for printing'
                                : 'Offline / Idle'}
                          </span>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {printer.isOwner && isSupabaseConfigured && (
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              loadMembers(printer.id);
                            }}
                            style={{ padding: '4px 8px', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                            title="Manage pending & active printer members"
                          >
                            <Users size={12} />
                            <span>Members</span>
                          </button>
                        )}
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
                          <button type="button" className="btn-ghost" style={{ padding: '4px 8px', fontSize: '0.75rem' }}>
                            Select
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Per-Device Key Pinning Warning & Verification */}
                    {needsDeviceVerify && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          padding: '8px 10px',
                          background: 'rgba(245, 158, 11, 0.1)',
                          border: '1px solid rgba(245, 158, 11, 0.35)',
                          borderRadius: 'var(--radius-sm)',
                          fontSize: '0.75rem',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--accent-amber)', fontWeight: 600 }}>
                            <ShieldAlert size={14} />
                            {printer.trustStatus === 'mismatch'
                              ? 'Key mismatch detected!'
                              : 'New device: verify fingerprint before printing'}
                          </span>
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => {
                              setVerifyPrinterId(verifyPrinterId === printer.id ? null : printer.id);
                              setVerifyError(null);
                              setVerifyInput('');
                            }}
                            style={{ padding: '2px 8px', fontSize: '0.72rem' }}
                          >
                            Verify Key
                          </button>
                        </div>

                        {verifyPrinterId === printer.id && (
                          <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            <div style={{ display: 'flex', gap: '6px' }}>
                              <input
                                type="text"
                                className="form-input"
                                style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', padding: '6px 8px' }}
                                placeholder="28-char join code or 16-char fingerprint"
                                value={verifyInput}
                                onChange={(e) => setVerifyInput(e.target.value)}
                              />
                              <button
                                type="button"
                                className="btn-primary"
                                onClick={() => handleVerifyDeviceKey(printer)}
                                style={{ padding: '0 12px', fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                              >
                                Pin Key
                              </button>
                            </div>
                            {printer.fingerprint && (
                              <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                                Server reports fingerprint: <code>{formatFingerprint(printer.fingerprint)}</code>
                              </span>
                            )}
                            {verifyError && <span className="form-error-text">{verifyError}</span>}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Owner Member Management Drawer */}
                    {managedPrinterId === printer.id && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          padding: '10px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          borderRadius: 'var(--radius-sm)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                        }}
                      >
                        <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                          Member Approvals & Access
                        </span>
                        {membersLoading ? (
                          <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Loading members...</span>
                        ) : membersError ? (
                          <span className="form-error-text">{membersError}</span>
                        ) : members.length === 0 ? (
                          <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                            No pending requests or active members yet.
                          </span>
                        ) : (
                          members.map((m) => (
                            <div
                              key={m.id}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '8px',
                                fontSize: '0.76rem',
                                padding: '6px 8px',
                                background: 'var(--bg-surface-elevated)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              <div>
                                <div style={{ fontWeight: 600 }}>
                                  {m.display_name}{' '}
                                  <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>@{m.username}</span>
                                </div>
                                <span
                                  style={{
                                    fontSize: '0.68rem',
                                    color: m.status === 'pending_approval' ? 'var(--accent-amber)' : 'var(--accent-emerald)',
                                    fontWeight: 600,
                                  }}
                                >
                                  {m.status === 'pending_approval' ? 'Pending approval' : 'Active member'}
                                </span>
                              </div>
                              <div style={{ display: 'flex', gap: '4px' }}>
                                {m.status === 'pending_approval' ? (
                                  <>
                                    <button
                                      type="button"
                                      className="btn-primary"
                                      onClick={() => handleMemberDecision(printer.id, m.id, 'approve')}
                                      style={{ padding: '4px 8px', fontSize: '0.7rem', display: 'flex', alignItems: 'center', gap: '3px' }}
                                    >
                                      <UserCheck size={12} /> Approve
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-ghost"
                                      onClick={() => handleMemberDecision(printer.id, m.id, 'reject')}
                                      style={{ padding: '4px 8px', fontSize: '0.7rem', color: 'var(--accent-rose)' }}
                                    >
                                      <UserX size={12} /> Reject
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn-ghost"
                                    onClick={() => handleMemberDecision(printer.id, m.id, 'remove')}
                                    style={{ padding: '4px 8px', fontSize: '0.7rem', color: 'var(--accent-rose)' }}
                                  >
                                    Remove
                                  </button>
                                )}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}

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
                          fontSize: '0.72rem',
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
          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '14px' }}>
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

            {activeTab === 'join' && (
              <div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '10px' }}>
                  Enter the 28-character join code provided by the printer owner. Your browser verifies the 16-char key fingerprint locally.
                </p>

                <form onSubmit={handleJoin} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="text"
                      className="form-input"
                      style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }}
                      placeholder="7K9M-2XP4-W6NB-VHWK-9YCJ-9ENZ-T5G8"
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
                        Verify this 16-character fingerprint matches your terminal before approving.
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
