// Supabase Realtime client service for live job status transitions and printer hardware alerts
import { JobStatus, HardwareEventType } from '@printit/shared';
import { supabase } from './supabaseClient';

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

  public subscribeToRealtime(): () => void {
    if (!supabase) return () => {};

    const jobChannel = supabase
      .channel('realtime:print_jobs')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'print_jobs' },
        (payload) => {
          const row = (payload.new || payload.old) as any;
          if (row && row.id) {
            this.dispatchJobUpdate({
              jobId: row.id,
              printerId: row.printer_id,
              status: row.status,
              errorMessage: row.error_message,
              updatedAt: row.updated_at || new Date().toISOString(),
            });
          }
        }
      )
      .subscribe();

    const alertChannel = supabase
      .channel('realtime:printer_events')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'printer_events' },
        (payload) => {
          const row = payload.new as any;
          if (row) {
            this.dispatchPrinterAlert({
              printerId: row.printer_id,
              eventType: row.event_type,
              severity: row.severity,
              message: row.message,
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase?.removeChannel(jobChannel);
      supabase?.removeChannel(alertChannel);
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
    // 1. Claimed after 1.5s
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

    // 2. Printing after 3.5s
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

    // 3. Printed after 6.5s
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
