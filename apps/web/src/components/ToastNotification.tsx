import React from 'react';
import {
  CheckCircle,
  AlertTriangle,
  Loader2,
  Printer,
  X,
  Info,
} from 'lucide-react';
import { JobStatus, HardwareEventType } from '@printit/shared';

export interface ToastItem {
  id: string;
  type: 'job' | 'hardware' | 'info';
  status?: JobStatus;
  hardwareEvent?: HardwareEventType;
  title: string;
  message: string;
  printerName?: string;
  timestamp: number;
}

interface ToastNotificationProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  onOpenQueue: () => void;
}

export const ToastNotification: React.FC<ToastNotificationProps> = ({
  toasts,
  onDismiss,
  onOpenQueue,
}) => {
  if (toasts.length === 0) return null;

  const renderIcon = (toast: ToastItem) => {
    if (toast.type === 'hardware') {
      return <AlertTriangle size={20} color="var(--accent-amber)" />;
    }

    switch (toast.status) {
      case 'claimed':
        return <Printer size={20} color="var(--accent-blue)" />;
      case 'printing':
        return <Loader2 size={20} color="var(--accent-blue)" className="animate-spin" />;
      case 'printed':
        return <CheckCircle size={20} color="var(--accent-emerald)" />;
      case 'failed':
        return <AlertTriangle size={20} color="var(--accent-rose)" />;
      default:
        return <Info size={20} color="var(--accent-blue)" />;
    }
  };

  return (
    <div className="toast-container" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast-card toast-${toast.status || toast.type}`}>
          <div className="toast-icon-wrapper">{renderIcon(toast)}</div>
          <div className="toast-content">
            <div className="toast-title">{toast.title}</div>
            <div className="toast-message">{toast.message}</div>
          </div>
          <div className="toast-actions">
            {toast.type === 'job' && (
              <button
                type="button"
                className="toast-btn-action"
                onClick={onOpenQueue}
              >
                Queue
              </button>
            )}
            <button
              type="button"
              className="toast-btn-close"
              onClick={() => onDismiss(toast.id)}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};
