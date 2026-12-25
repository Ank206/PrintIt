import React, { useState } from 'react';
import {
  Printer,
  Shield,
  ArrowRight,
  Lock,
  CheckCircle2,
  Mail,
  Eye,
  EyeOff,
  KeyRound,
} from 'lucide-react';
import {
  isSupabaseConfigured,
  signInWithPassword,
  signUpWithPassword,
  resendConfirmationEmail,
  sendPasswordReset,
  updatePassword,
  sendMagicLink,
} from '../services/supabaseClient.js';

type AuthMode = 'signin' | 'signup' | 'magic' | 'reset';

interface CheckEmailState {
  kind: 'signup' | 'magic' | 'reset';
  email: string;
  note?: string;
}

interface LoginScreenProps {
  onLogin: (email: string) => void;
  onDemoBypass?: () => void;
  isRecoveryMode?: boolean;
  onRecoveryComplete?: () => void;
}

const MIN_PASSWORD_LENGTH = 8;

export const LoginScreen: React.FC<LoginScreenProps> = ({
  onLogin,
  onDemoBypass,
  isRecoveryMode = false,
  onRecoveryComplete,
}) => {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  const [checkEmail, setCheckEmail] = useState<CheckEmailState | null>(null);
  const [showResendOnSignIn, setShowResendOnSignIn] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError(null);
    setInfoMessage(null);
    setShowResendOnSignIn(false);
    setCheckEmail(null);
    setPassword('');
    setConfirmPassword('');
  };

  const validateEmail = (value: string): boolean => {
    const trimmed = value.trim();
    return Boolean(trimmed && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed));
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateEmail(email)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setError(null);
    setInfoMessage(null);
    setShowResendOnSignIn(false);

    if (!isSupabaseConfigured) {
      onLogin(email.trim());
      return;
    }

    setIsBusy(true);
    try {
      await signInWithPassword(email, password);
      onLogin(email.trim());
    } catch (err: any) {
      const msg = err?.message || 'Invalid email or password.';
      setError(msg);
      if (msg.toLowerCase().includes('confirm')) {
        setShowResendOnSignIn(true);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateEmail(email)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setError(null);
    setInfoMessage(null);

    if (!isSupabaseConfigured) {
      onLogin(email.trim());
      return;
    }

    setIsBusy(true);
    try {
      const result = await signUpWithPassword(email, password);
      if (!result.needsConfirmation && result.session) {
        onLogin(email.trim());
        return;
      }
      setCheckEmail({
        kind: 'signup',
        email: email.trim(),
        note: result.alreadyRegistered
          ? 'If an unconfirmed account exists for this email, check your inbox for the confirmation link — otherwise sign in with your password.'
          : undefined,
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to create account.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSendMagicLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateEmail(email)) {
      setError('Please enter a valid email address.');
      return;
    }

    setError(null);
    setInfoMessage(null);

    if (!isSupabaseConfigured) {
      setCheckEmail({ kind: 'magic', email: email.trim() });
      return;
    }

    setIsBusy(true);
    try {
      await sendMagicLink(email);
      setCheckEmail({ kind: 'magic', email: email.trim() });
    } catch (err: any) {
      setError(err?.message || 'Failed to send magic link.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSendReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateEmail(email)) {
      setError('Please enter a valid email address.');
      return;
    }

    setError(null);
    setInfoMessage(null);

    if (!isSupabaseConfigured) {
      setCheckEmail({ kind: 'reset', email: email.trim() });
      return;
    }

    setIsBusy(true);
    try {
      await sendPasswordReset(email);
      setCheckEmail({ kind: 'reset', email: email.trim() });
    } catch (err: any) {
      setError(err?.message || 'Failed to send password reset email.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleResend = async () => {
    const targetEmail = (checkEmail?.email || email).trim();
    if (!validateEmail(targetEmail)) return;
    setError(null);
    setInfoMessage(null);
    setIsBusy(true);
    try {
      if (checkEmail?.kind === 'magic') {
        await sendMagicLink(targetEmail);
      } else if (checkEmail?.kind === 'reset') {
        await sendPasswordReset(targetEmail);
      } else {
        await resendConfirmationEmail(targetEmail);
      }
      setInfoMessage(`Sent another email to ${targetEmail}.`);
    } catch (err: any) {
      setError(err?.message || 'Could not resend email.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleUpdateRecoveredPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('Passwords do not match.');
      return;
    }

    setError(null);
    setIsBusy(true);
    try {
      await updatePassword(newPassword);
      setNewPassword('');
      setConfirmNewPassword('');
      onRecoveryComplete?.();
    } catch (err: any) {
      setError(err?.message || 'Failed to update password.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-card">
        <div className="auth-header">
          <div className="brand-logo-large">
            <Printer size={28} />
          </div>
          <h1 className="auth-title">PrintIt</h1>
          <div className="security-badge">
            <Shield size={12} color="var(--accent-emerald)" />
            <span>End-to-End Encrypted Remote Printing</span>
          </div>
        </div>

        {isRecoveryMode ? (
          <form onSubmit={handleUpdateRecoveredPassword} className="auth-form">
            <div style={{ textAlign: 'center', marginBottom: '4px' }}>
              <h2 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Set a New Password
              </h2>
              <p className="form-hint" style={{ marginTop: '4px' }}>
                Choose a strong password (at least {MIN_PASSWORD_LENGTH} characters).
              </p>
            </div>

            <div className="form-group">
              <label htmlFor="recovery-password" className="form-label">
                New Password
              </label>
              <input
                id="recovery-password"
                type="password"
                className="form-input"
                placeholder="At least 8 characters"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                disabled={isBusy}
                autoFocus
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="recovery-confirm" className="form-label">
                Confirm New Password
              </label>
              <input
                id="recovery-confirm"
                type="password"
                className="form-input"
                placeholder="Repeat your new password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                disabled={isBusy}
                required
              />
            </div>

            {error && <div className="form-error">{error}</div>}

            <button type="submit" className="btn-primary" disabled={isBusy}>
              <CheckCircle2 size={16} />
              <span>{isBusy ? 'Updating...' : 'Update Password & Continue'}</span>
            </button>
          </form>
        ) : checkEmail ? (
          <div className="auth-form" style={{ textAlign: 'center' }}>
            <div
              style={{
                width: '48px',
                height: '48px',
                borderRadius: '50%',
                background: 'rgba(16, 185, 129, 0.14)',
                color: 'var(--accent-emerald)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto',
              }}
            >
              <Mail size={22} />
            </div>

            <div>
              <h2 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                {checkEmail.kind === 'signup'
                  ? 'Confirm Your Email Address'
                  : checkEmail.kind === 'magic'
                  ? 'Check Your Magic Link'
                  : 'Password Reset Sent'}
              </h2>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '6px', lineHeight: 1.5 }}>
                {checkEmail.note || (
                  <>
                    We sent a{' '}
                    {checkEmail.kind === 'signup'
                      ? 'confirmation link'
                      : checkEmail.kind === 'magic'
                      ? 'sign-in magic link'
                      : 'password reset link'}{' '}
                    to <strong>{checkEmail.email}</strong>. Click the link in your inbox to continue.
                  </>
                )}
              </p>
            </div>

            {error && <div className="form-error">{error}</div>}
            {infoMessage && (
              <div
                style={{
                  padding: '8px 12px',
                  background: 'rgba(16, 185, 129, 0.12)',
                  border: '1px solid var(--accent-emerald)',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--accent-emerald)',
                  fontSize: '0.8rem',
                  fontWeight: 500,
                }}
              >
                {infoMessage}
              </div>
            )}

            {isSupabaseConfigured && (
              <button type="button" className="btn-primary" onClick={handleResend} disabled={isBusy}>
                <Mail size={16} />
                <span>{isBusy ? 'Sending...' : 'Resend Email'}</span>
              </button>
            )}

            <button
              type="button"
              className="btn-ghost"
              onClick={() => switchMode('signin')}
              disabled={isBusy}
            >
              Back to Sign In
            </button>
          </div>
        ) : (
          <>
            {(mode === 'signin' || mode === 'signup') && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '6px',
                  background: 'var(--bg-surface-elevated)',
                  padding: '4px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-subtle)',
                  marginBottom: '18px',
                }}
              >
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  disabled={isBusy}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)',
                    border: 'none',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    background: mode === 'signin' ? 'var(--bg-surface)' : 'transparent',
                    color: mode === 'signin' ? 'var(--text-primary)' : 'var(--text-secondary)',
                    boxShadow: mode === 'signin' ? 'var(--shadow-sm)' : 'none',
                  }}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  disabled={isBusy}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)',
                    border: 'none',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    background: mode === 'signup' ? 'var(--bg-surface)' : 'transparent',
                    color: mode === 'signup' ? 'var(--text-primary)' : 'var(--text-secondary)',
                    boxShadow: mode === 'signup' ? 'var(--shadow-sm)' : 'none',
                  }}
                >
                  Create Account
                </button>
              </div>
            )}

            {mode === 'signin' && (
              <form onSubmit={handleSignIn} className="auth-form">
                <div className="form-group">
                  <label htmlFor="login-email" className="form-label">
                    Email Address
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    className="form-input"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={isBusy}
                    autoComplete="email"
                    autoFocus
                  />
                </div>

                <div className="form-group">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label htmlFor="login-password" className="form-label">
                      Password
                    </label>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => switchMode('reset')}
                      disabled={isBusy}
                      style={{ fontSize: '0.76rem' }}
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div style={{ position: 'relative' }}>
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      className="form-input"
                      style={{ paddingRight: '42px' }}
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={isBusy}
                      autoComplete="current-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      style={{
                        position: 'absolute',
                        right: '10px',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                        display: 'flex',
                        padding: '4px',
                      }}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                {error && <div className="form-error">{error}</div>}
                {infoMessage && (
                  <div className="form-hint" style={{ color: 'var(--accent-emerald)', fontWeight: 600 }}>
                    {infoMessage}
                  </div>
                )}

                {showResendOnSignIn && isSupabaseConfigured && (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={handleResend}
                    disabled={isBusy}
                    style={{ fontSize: '0.82rem' }}
                  >
                    <Mail size={14} />
                    <span>Resend Confirmation Email</span>
                  </button>
                )}

                <button type="submit" className="btn-primary" disabled={isBusy}>
                  <span>{isBusy ? 'Signing In...' : 'Sign In'}</span>
                  <ArrowRight size={16} />
                </button>

                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '4px 0' }}>
                  <div style={{ flex: 1, height: '1px', background: 'var(--border-subtle)' }} />
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                    or
                  </span>
                  <div style={{ flex: 1, height: '1px', background: 'var(--border-subtle)' }} />
                </div>

                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => switchMode('magic')}
                  disabled={isBusy}
                  style={{ width: '100%', fontSize: '0.84rem' }}
                >
                  <Mail size={15} />
                  <span>Passwordless Magic Link (Fallback)</span>
                </button>
              </form>
            )}

            {mode === 'signup' && (
              <form onSubmit={handleSignUp} className="auth-form">
                <div className="form-group">
                  <label htmlFor="signup-email" className="form-label">
                    Email Address
                  </label>
                  <input
                    id="signup-email"
                    type="email"
                    className="form-input"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={isBusy}
                    autoComplete="email"
                    autoFocus
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="signup-password" className="form-label">
                    Password
                  </label>
                  <div style={{ position: 'relative' }}>
                    <input
                      id="signup-password"
                      type={showPassword ? 'text' : 'password'}
                      className="form-input"
                      style={{ paddingRight: '42px' }}
                      placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={isBusy}
                      autoComplete="new-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      style={{
                        position: 'absolute',
                        right: '10px',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                        display: 'flex',
                        padding: '4px',
                      }}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="signup-confirm" className="form-label">
                    Confirm Password
                  </label>
                  <input
                    id="signup-confirm"
                    type={showPassword ? 'text' : 'password'}
                    className="form-input"
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    disabled={isBusy}
                    autoComplete="new-password"
                  />
                  <span className="form-hint">
                    Email confirmation is required before your first sign-in.
                  </span>
                </div>

                {error && <div className="form-error">{error}</div>}

                <button type="submit" className="btn-primary" disabled={isBusy}>
                  <span>{isBusy ? 'Creating Account...' : 'Create Account'}</span>
                  <ArrowRight size={16} />
                </button>
              </form>
            )}

            {mode === 'magic' && (
              <form onSubmit={handleSendMagicLink} className="auth-form">
                <div className="form-group">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label htmlFor="magic-email" className="form-label">
                      Email Address
                    </label>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => switchMode('signin')}
                      disabled={isBusy}
                      style={{ fontSize: '0.78rem' }}
                    >
                      Use password instead
                    </button>
                  </div>
                  <input
                    id="magic-email"
                    type="email"
                    className="form-input"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={isBusy}
                    autoComplete="email"
                    autoFocus
                  />
                  <span className="form-hint">
                    We&apos;ll email you a one-click sign-in link (no password required).
                  </span>
                </div>

                {error && <div className="form-error">{error}</div>}

                <button type="submit" className="btn-primary" disabled={isBusy}>
                  <Mail size={16} />
                  <span>{isBusy ? 'Sending Link...' : 'Send Magic Link'}</span>
                </button>
              </form>
            )}

            {mode === 'reset' && (
              <form onSubmit={handleSendReset} className="auth-form">
                <div className="form-group">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label htmlFor="reset-email" className="form-label">
                      Account Email
                    </label>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => switchMode('signin')}
                      disabled={isBusy}
                      style={{ fontSize: '0.78rem' }}
                    >
                      Back to sign in
                    </button>
                  </div>
                  <input
                    id="reset-email"
                    type="email"
                    className="form-input"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={isBusy}
                    autoComplete="email"
                    autoFocus
                  />
                  <span className="form-hint">
                    We&apos;ll send a link to reset your password.
                  </span>
                </div>

                {error && <div className="form-error">{error}</div>}

                <button type="submit" className="btn-primary" disabled={isBusy}>
                  <KeyRound size={16} />
                  <span>{isBusy ? 'Sending...' : 'Send Password Reset Link'}</span>
                </button>
              </form>
            )}
          </>
        )}

        <div className="auth-trust-box">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--accent-emerald)', fontWeight: 600, fontSize: '0.78rem' }}>
            <Lock size={13} />
            <span>Zero-Knowledge Architecture</span>
          </div>
          <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px', lineHeight: 1.4 }}>
            Documents are encrypted in your browser with libsodium (XChaCha20-Poly1305) and decrypted only on your paired printer host before spooling to CUPS.
          </p>
        </div>

        {!isSupabaseConfigured && onDemoBypass && (
          <div style={{ marginTop: '20px', borderTop: '1px solid var(--border-subtle)', paddingTop: '16px', textAlign: 'center' }}>
            <button
              type="button"
              className="btn-ghost"
              onClick={onDemoBypass}
              style={{ width: '100%', fontSize: '0.85rem' }}
            >
              Quick Preview (Offline Demo Profile)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
