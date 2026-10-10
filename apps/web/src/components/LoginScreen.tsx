import React, { useState } from 'react';
import { Printer, Shield, ArrowRight, Lock, CheckCircle2 } from 'lucide-react';

interface LoginScreenProps {
  onLogin: (email: string) => void;
  onDemoBypass: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLogin, onDemoBypass }) => {
  const [email, setEmail] = useState('');
  const [sentOtp, setSentOtp] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmitEmail = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !email.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    setError(null);
    setSentOtp(true);
  };

  const handleVerifyOtp = (e: React.FormEvent) => {
    e.preventDefault();
    if (otpCode.length < 6) {
      setError('Please enter the 6-digit verification code.');
      return;
    }
    setError(null);
    onLogin(email);
  };

  return (
    <div className="auth-container">
      <div className="auth-card">
        {/* Brand Banner */}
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

        {!sentOtp ? (
          <form onSubmit={handleSubmitEmail} className="auth-form">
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
                autoFocus
              />
              <span className="form-hint">
                We'll send a secure one-time passcode to sign in or create your account.
              </span>
            </div>

            {error && <div className="form-error">{error}</div>}

            <button type="submit" className="btn-primary">
              <span>Send Verification Code</span>
              <ArrowRight size={16} />
            </button>
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} className="auth-form">
            <div className="form-group">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <label htmlFor="otp-code" className="form-label">
                  6-Digit Passcode
                </label>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setSentOtp(false)}
                >
                  Change email
                </button>
              </div>
              <input
                id="otp-code"
                type="text"
                maxLength={6}
                className="form-input"
                style={{ textAlign: 'center', letterSpacing: '0.3em', fontSize: '1.2rem', fontWeight: 700 }}
                placeholder="123456"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                autoFocus
              />
              <span className="form-hint">
                Sent to <strong>{email}</strong>. For preview test, any 6 digits work!
              </span>
            </div>

            {error && <div className="form-error">{error}</div>}

            <button type="submit" className="btn-primary">
              <CheckCircle2 size={16} />
              <span>Verify & Continue</span>
            </button>
          </form>
        )}

        {/* E2EE Trust Assurance */}
        <div className="auth-trust-box">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--accent-emerald)', fontWeight: 600, fontSize: '0.78rem' }}>
            <Lock size={13} />
            <span>Zero-Knowledge Architecture</span>
          </div>
          <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px', lineHeight: 1.4 }}>
            Documents are encrypted in your browser with libsodium (XChaCha20-Poly1305) and decrypted only in RAM inside the printer daemon.
          </p>
        </div>

        {/* Demo Fast Track */}
        <div style={{ marginTop: '20px', borderTop: '1px solid var(--border-subtle)', paddingTop: '16px', textAlign: 'center' }}>
          <button
            type="button"
            className="btn-ghost"
            onClick={onDemoBypass}
            style={{ width: '100%', fontSize: '0.85rem' }}
          >
            Quick Preview (Skip Sign-In with Demo Profile)
          </button>
        </div>
      </div>
    </div>
  );
};
