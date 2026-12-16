import React, { useState } from 'react';
import { UserCheck, ArrowRight } from 'lucide-react';
import { onboardingProfileSchema } from '@printit/shared';

interface OnboardingScreenProps {
  initialEmail?: string;
  initialDisplayName?: string;
  initialUsername?: string;
  initialPhone?: string;
  onComplete: (profile: { displayName: string; username: string; phone: string }) => Promise<void> | void;
}

export const OnboardingScreen: React.FC<OnboardingScreenProps> = ({
  initialEmail = '',
  initialDisplayName = '',
  initialUsername = '',
  initialPhone = '',
  onComplete,
}) => {
  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [username, setUsername] = useState(initialUsername);
  const [phone, setPhone] = useState(initialPhone);
  const [isSaving, setIsSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ displayName?: string; username?: string; phone?: string }>({});

  const validate = () => {
    const result = onboardingProfileSchema.safeParse({
      displayName: displayName.trim(),
      username: username.trim(),
      phone: phone.trim() || null,
    });

    if (!result.success) {
      const fieldErrors: { displayName?: string; username?: string; phone?: string } = {};
      for (const issue of result.error.issues) {
        const path = issue.path[0] as 'displayName' | 'username' | 'phone';
        if (path && !fieldErrors[path]) {
          fieldErrors[path] = issue.message;
        }
      }
      setErrors(fieldErrors);
      return false;
    }

    setErrors({});
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setSubmitError(null);
    setIsSaving(true);
    try {
      await onComplete({
        displayName: displayName.trim(),
        username: username.toLowerCase().trim(),
        phone: phone.trim(),
      });
    } catch (err: any) {
      setSubmitError(err?.message || 'Could not save profile.');
    } finally {
      setIsSaving(false);
    }
  };

  const currentDateStr = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  return (
    <div className="auth-container">
      <div className="auth-card" style={{ maxWidth: '520px' }}>
        <div className="auth-header">
          <div className="brand-logo-large" style={{ background: 'linear-gradient(135deg, var(--accent-blue), var(--accent-emerald))' }}>
            <UserCheck size={28} />
          </div>
          <h1 className="auth-title">Complete Your Profile</h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '4px' }}>
            Signed in as <strong>{initialEmail || 'your account'}</strong>. Set up how your name appears on approvals and margin print stamps.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="auth-form">
          <div className="form-group">
            <label htmlFor="display-name" className="form-label">
              Full Display Name
            </label>
            <input
              id="display-name"
              type="text"
              className={`form-input ${errors.displayName ? 'input-error' : ''}`}
              placeholder="e.g. Anush Kapoor"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (errors.displayName) setErrors((prev) => ({ ...prev, displayName: undefined }));
              }}
              disabled={isSaving}
              required
            />
            {errors.displayName && <span className="form-error-text">{errors.displayName}</span>}
          </div>

          <div className="form-group">
            <label htmlFor="username" className="form-label">
              Unique Username
            </label>
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', fontSize: '0.9rem', fontWeight: 600 }}>
                @
              </span>
              <input
                id="username"
                type="text"
                className={`form-input ${errors.username ? 'input-error' : ''}`}
                style={{ paddingLeft: '28px' }}
                placeholder="your_handle"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''));
                  if (errors.username) setErrors((prev) => ({ ...prev, username: undefined }));
                }}
                disabled={isSaving}
                required
              />
            </div>
            {errors.username ? (
              <span className="form-error-text">{errors.username}</span>
            ) : (
              <span className="form-hint">Unique handle for printer sharing and approvals.</span>
            )}
          </div>

          <div className="form-group">
            <label htmlFor="phone" className="form-label">
              Phone Number (For Print Margin Identification)
            </label>
            <input
              id="phone"
              type="tel"
              className={`form-input ${errors.phone ? 'input-error' : ''}`}
              placeholder="+91 98765 43210"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                if (errors.phone) setErrors((prev) => ({ ...prev, phone: undefined }));
              }}
              disabled={isSaving}
            />
            {errors.phone ? (
              <span className="form-error-text">{errors.phone}</span>
            ) : (
              <span className="form-hint">Optional. Used on sheet margin stamps if enabled.</span>
            )}
          </div>

          <div
            style={{
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: '12px',
              marginTop: '4px',
            }}
          >
            <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Live Margin Stamp Preview
            </span>
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '0.75rem',
                color: 'var(--text-primary)',
                marginTop: '6px',
                padding: '6px 10px',
                background: 'rgba(0,0,0,0.2)',
                borderRadius: 'var(--radius-sm)',
                border: '1px dashed var(--border-subtle)',
              }}
            >
              Printed for: {displayName || 'Your Name'} {phone ? ` • ${phone}` : ''} • {currentDateStr}
            </div>
          </div>

          {submitError && <div className="form-error">{submitError}</div>}

          <button type="submit" className="btn-primary" style={{ marginTop: '8px' }} disabled={isSaving}>
            <span>{isSaving ? 'Saving...' : 'Save Profile & Start Printing'}</span>
            <ArrowRight size={16} />
          </button>
        </form>
      </div>
    </div>
  );
};
