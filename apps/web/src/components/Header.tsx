import React from 'react';
import {
  Printer,
  Shield,
  Clock,
  Sun,
  Moon,
  ChevronDown,
} from 'lucide-react';

interface HeaderProps {
  printerName: string;
  isOnline: boolean;
  username: string;
  displayName: string;
  pendingJobsCount: number;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenHistory: () => void;
  onOpenProfile: () => void;
  onOpenPrinters: () => void;
  currentScreen?: string;
  onNavigateScreen?: (screen: 'auth' | 'onboarding' | 'main') => void;
}

export const Header: React.FC<HeaderProps> = ({
  printerName,
  isOnline,
  username,
  displayName,
  pendingJobsCount,
  theme,
  onToggleTheme,
  onOpenHistory,
  onOpenProfile,
  onOpenPrinters,
  currentScreen = 'main',
  onNavigateScreen,
}) => {
  const getInitials = (name: string) => {
    return name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  return (
    <header className="app-header">
      {/* Brand & Security Status */}
      <div className="brand-wrapper">
        <div className="brand-logo">
          <Printer size={18} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className="brand-name">PrintIt</span>
            <span className="brand-security-pill">
              <Shield size={10} color="var(--accent-emerald)" />
              <span>E2EE</span>
            </span>
          </div>
        </div>
      </div>

      {/* Screen Preview Navigator (helpful to test all views) */}
      {onNavigateScreen && (
        <div className="header-view-switcher">
          <button
            type="button"
            className={`view-switcher-btn ${currentScreen === 'main' ? 'active' : ''}`}
            onClick={() => onNavigateScreen('main')}
          >
            Workspace
          </button>
          <button
            type="button"
            className={`view-switcher-btn ${currentScreen === 'onboarding' ? 'active' : ''}`}
            onClick={() => onNavigateScreen('onboarding')}
          >
            Profile Setup
          </button>
          <button
            type="button"
            className={`view-switcher-btn ${currentScreen === 'auth' ? 'active' : ''}`}
            onClick={() => onNavigateScreen('auth')}
          >
            Sign In
          </button>
        </div>
      )}

      {/* Interactive Controls & User Menu */}
      <div className="header-actions">
        {/* Active Printer Switcher Button */}
        <button
          type="button"
          className="header-pill-btn printer-pill"
          onClick={onOpenPrinters}
          title="Manage & switch printers"
        >
          <div className={`status-dot ${isOnline ? '' : 'offline'}`} />
          <span className="pill-text">{printerName}</span>
          <ChevronDown size={12} color="var(--text-muted)" />
        </button>

        {/* User Account / Profile Button */}
        <button
          type="button"
          className="header-pill-btn user-pill"
          onClick={onOpenProfile}
          title={`Profile & Stats for ${displayName} (@${username})`}
        >
          <div className="user-avatar-mini">
            {getInitials(displayName || 'User')}
          </div>
          <span className="pill-text user-pill-text">{displayName || `@${username}`}</span>
          <ChevronDown size={12} color="var(--text-muted)" className="user-pill-chevron" />
        </button>

        {/* Theme Switcher Button */}
        <button
          type="button"
          className="header-icon-btn"
          onClick={onToggleTheme}
          title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`}
        >
          {theme === 'dark' ? (
            <Sun size={17} color="var(--accent-amber)" />
          ) : (
            <Moon size={17} color="var(--accent-blue)" />
          )}
        </button>

        {/* Queue / History Drawer Button */}
        <button
          type="button"
          className="header-icon-btn"
          onClick={onOpenHistory}
          title="Print queue & history"
        >
          <Clock size={17} />
          {pendingJobsCount > 0 && (
            <span className="queue-counter-badge">
              {pendingJobsCount}
            </span>
          )}
        </button>
      </div>
    </header>
  );
};
