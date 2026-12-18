// Supabase Realtime client service for live job status transitions and printer hardware alerts
import {
  JobStatus,
  HardwareEventType,
  hardwareEventTypeSchema,
  eventSeveritySchema,
} from '@printit/shared';
import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';

const VALID_JOB_STATUSES = new Set<JobStatus>([
  'pending',
  'claimed',
  'printing',
  'printed',
  'failed',
  'cancelled',
  'expired',
  'delayed',
]);

export interface JobStatusUpdate {
  jobId: string;
  printerId: string;
  status: JobStatus;
  errorMessage?: string | null;
  updatedAt: string;
}

export interface PrinterAlertUpdate {
  printerId: string;
  eventType: HardwareEventType;
  severity: 'info' | 'warning' | 'error';
  message: string;
}

export type JobUpdateCallback = (update: JobStatusUpdate) => void;
export type PrinterAlertCallback = (alert: PrinterAlertUpdate) => void;

class RealtimeNotificationService {
  private jobListeners: Set<JobUpdateCallback> = new Set();
  private alertListeners: Set<PrinterAlertCallback> = new Set();
  private activeChannels: RealtimeChannel[] = [];
  private subscribedUserId: string | null = null;

  public teardown(): void {
    if (supabase && this.activeChannels.length > 0) {
      for (const ch of this.activeChannels) {
        supabase.removeChannel(ch);
      }
    }
    this.activeChannels = [];
    this.subscribedUserId = null;
  }

  /**
   * Subscribes to authenticated, user-scoped Realtime channels.
   * Never opens WebSocket channels as `anon` when `userId` is absent.
   */
  public subscribeToRealtime(userId?: string | null): () => void {
    if (!supabase || !userId) {
      this.teardown();
      return () => {};
    }

    if (this.subscribedUserId === userId && this.activeChannels.length > 0) {
      return () => this.teardown();
    }

    this.teardown();
    this.subscribedUserId = userId;

    const jobChannel = supabase
      .channel(`realtime:print_jobs:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'print_jobs',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.new as Record<string, unknown> | null;
          if (
            !row ||
            typeof row.id !== 'string' ||
            typeof row.printer_id !== 'string' ||
            typeof row.status !== 'string' ||
            !VALID_JOB_STATUSES.has(row.status as JobStatus)
          ) {
            return;
          }

          this.dispatchJobUpdate({
            jobId: row.id,
            printerId: row.printer_id,
            status: row.status as JobStatus,
            errorMessage: typeof row.error_message === 'string' ? row.error_message : null,
            updatedAt:
              typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
          });
        }
      )
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('[PrintIt Realtime] print_jobs channel status:', status);
        }
      });

    const alertChannel = supabase
      .channel(`realtime:printer_events:${userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'printer_events' },
        (payload) => {
          const row = payload.new as Record<string, unknown> | null;
          if (!row || typeof row.printer_id !== 'string' || typeof row.message !== 'string') {
            return;
          }
          const parsedEvent = hardwareEventTypeSchema.safeParse(row.event_type);
          const parsedSeverity = eventSeveritySchema.safeParse(row.severity);
          if (!parsedEvent.success || !parsedSeverity.success) return;

          this.dispatchPrinterAlert({
            printerId: row.printer_id,
            eventType: parsedEvent.data,
            severity: parsedSeverity.data,
            message: row.message,
          });
        }
      )
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('[PrintIt Realtime] printer_events channel status:', status);
        }
      });

    this.activeChannels = [jobChannel, alertChannel];

    return () => {
      this.teardown();
    };
  }

  public onJobUpdate(callback: JobUpdateCallback): () => void {
    this.jobListeners.add(callback);
    return () => this.jobListeners.delete(callback);
  }

  public onPrinterAlert(callback: PrinterAlertCallback): () => void {
    this.alertListeners.add(callback);
    return () => this.alertListeners.delete(callback);
  }

  /**
   * Dispatches job status transitions to active UI listeners.
   */
  public dispatchJobUpdate(update: JobStatusUpdate): void {
    this.jobListeners.forEach((listener) => {
      try {
        listener(update);
      } catch (err) {
        console.error('Error in job update listener:', err);
      }
    });
  }

  /**
   * Dispatches printer hardware alerts to active UI listeners.
   */
  public dispatchPrinterAlert(alert: PrinterAlertUpdate): void {
    this.alertListeners.forEach((listener) => {
      try {
        listener(alert);
      } catch (err) {
        console.error('Error in printer alert listener:', err);
      }
    });
  }

  /**
   * Simulates full live job lifecycle progression for testing and preview modes.
   * pending -> claimed -> printing -> printed
   */
  public simulateJobLifecycle(
    jobId: string,
    printerId: string,
    onProgress?: (status: JobStatus) => void
  ): void {
    setTimeout(() => {
      const update: JobStatusUpdate = {
        jobId,
        printerId,
        status: 'claimed',
        updatedAt: new Date().toISOString(),
      };
      this.dispatchJobUpdate(update);
      onProgress?.('claimed');
    }, 1500);

    setTimeout(() => {
      const update: JobStatusUpdate = {
        jobId,
        printerId,
        status: 'printing',
        updatedAt: new Date().toISOString(),
      };
      this.dispatchJobUpdate(update);
      onProgress?.('printing');
    }, 3500);

    setTimeout(() => {
      const update: JobStatusUpdate = {
        jobId,
        printerId,
        status: 'printed',
        updatedAt: new Date().toISOString(),
      };
      this.dispatchJobUpdate(update);
      onProgress?.('printed');
    }, 6500);
  }
}

export const realtimeService = new RealtimeNotificationService();
