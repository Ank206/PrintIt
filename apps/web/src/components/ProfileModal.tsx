import React, { useState } from 'react';
import {
  X,
  User,
  LogOut,
  Moon,
  Sun,
  Printer,
  Sparkles,
  FileCheck,
  Edit2,
  Check,
} from 'lucide-react';
import { JoinedPrinter } from './JoinPrinterModal.js';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  userProfile: {
    displayName: string;
    username: string;
    phone: string;
  };
  onUpdateProfile: (updated: { displayName: string; phone: string }) => void;
  onLogout: () => void;
  joinedPrinters: JoinedPrinter[];
  onOpenPrintersModal: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  stats: {
    totalPrinted: number;
    pagesSaved: number;
  };
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  isOpen,
  onClose,
  userProfile,
  onUpdateProfile,
  onLogout,
  joinedPrinters,
  onOpenPrintersModal,
  theme,
  onToggleTheme,
  stats,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editDisplayName, setEditDisplayName] = useState(userProfile.displayName);
  const [editPhone, setEditPhone] = useState(userProfile.phone);

  if (!isOpen) return null;

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateProfile({
      displayName: editDisplayName.trim() || userProfile.displayName,
      phone: editPhone.trim(),
    });
    setIsEditing(false);
  };

  const getInitials = (name: string) => {
    return name
      .split(' ')
      .map((part) => part[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: '480px' }} onClick={(e) => e.stopPropagation()}>
        {/* Modal Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <User size={18} color="var(--accent-emerald)" />
            <h2 className="modal-title">Account & Profile</h2>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {/* User Info Card */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '16px',
              padding: '16px',
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
              marginBottom: '18px',
            }}
          >
            <div
              style={{
                width: '56px',
                height: '56px',
                borderRadius: '50%',
                background: 'linear-gradient(135deg, var(--accent-emerald), var(--accent-blue))',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '1.25rem',
                fontWeight: 700,
                color: 'white',
                boxShadow: '0 4px 12px rgba(16, 185, 129, 0.3)',
                flexShrink: 0,
              }}
            >
              {getInitials(userProfile.displayName)}
            </div>

            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {userProfile.displayName}
                </span>
                <span
                  style={{
                    fontSize: '0.65rem',
                    background: 'rgba(59, 130, 246, 0.15)',
                    color: 'var(--accent-blue)',
                    padding: '2px 8px',
                    borderRadius: 'var(--radius-full)',
                    fontWeight: 600,
                  }}
                >
                  Verified
                </span>
              </div>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                @{userProfile.username}
              </div>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                {userProfile.phone || 'No phone set'}
              </div>
            </div>

            <button
              type="button"
              className="btn-ghost"
              onClick={() => setIsEditing(!isEditing)}
              style={{ padding: '8px', borderRadius: 'var(--radius-md)' }}
              title="Edit Profile"
            >
              <Edit2 size={16} />
            </button>
          </div>

          {/* Edit Profile Form (collapsible) */}
          {isEditing && (
            <form
              onSubmit={handleSaveProfile}
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-focus)',
                borderRadius: 'var(--radius-md)',
                padding: '14px',
                marginBottom: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                Edit Profile Info
              </span>
              <div>
                <label className="form-label">Display Name</label>
                <input
                  type="text"
                  className="form-input"
                  value={editDisplayName}
                  onChange={(e) => setEditDisplayName(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="form-label">Phone Number</label>
                <input
                  type="tel"
                  className="form-input"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                />
              </div>
              <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '4px' }}>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setIsEditing(false)}
                  style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  style={{ padding: '6px 14px', fontSize: '0.8rem' }}
                >
                  <Check size={14} /> Save
                </button>
              </div>
            </form>
          )}

          {/* Usage & Environmental Stats */}
          <div style={{ marginBottom: '18px' }}>
            <span className="control-label" style={{ display: 'block', marginBottom: '8px' }}>
              Printing Impact & Stats
            </span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
              <div
                style={{
                  background: 'var(--bg-surface-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                  padding: '12px 10px',
                  textAlign: 'center',
                }}
              >
                <FileCheck size={18} color="var(--accent-blue)" style={{ margin: '0 auto 4px auto' }} />
                <div style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {stats.totalPrinted}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Sheets Printed</div>
              </div>

              <div
                style={{
                  background: 'var(--bg-surface-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                  padding: '12px 10px',
                  textAlign: 'center',
                }}
              >
                <Sparkles size={18} color="var(--accent-emerald)" style={{ margin: '0 auto 4px auto' }} />
                <div style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--accent-emerald)' }}>
                  {stats.pagesSaved}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Pages Saved</div>
              </div>

              <div
                style={{
                  background: 'var(--bg-surface-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                  padding: '12px 10px',
                  textAlign: 'center',
                }}
              >
                <Printer size={18} color="var(--accent-amber)" style={{ margin: '0 auto 4px auto' }} />
                <div style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {joinedPrinters.length}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Printers Joined</div>
              </div>
            </div>
          </div>

          {/* Quick Actions & Settings */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '20px' }}>
            <button
              type="button"
              className="menu-action-btn"
              onClick={() => {
                onClose();
                onOpenPrintersModal();
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <Printer size={16} color="var(--accent-blue)" />
                <span>Manage Printers ({joinedPrinters.length})</span>
              </div>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Switch / Join →</span>
            </button>

            <button type="button" className="menu-action-btn" onClick={onToggleTheme}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                {theme === 'dark' ? (
                  <Sun size={16} color="var(--accent-amber)" />
                ) : (
                  <Moon size={16} color="var(--accent-blue)" />
                )}
                <span>Appearance</span>
              </div>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textTransform: 'capitalize' }}>
                {theme} Mode
              </span>
            </button>
          </div>

          {/* Logout Section */}
          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '16px' }}>
            <button
              type="button"
              className="btn-danger-outline"
              onClick={() => {
                onClose();
                onLogout();
              }}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                padding: '10px 16px',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <LogOut size={16} />
              <span>Sign Out of PrintIt</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
