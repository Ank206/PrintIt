import { z } from 'zod';

export const pushSubscriptionKeysSchema = z.object({
  p256dh: z.string().min(1, 'p256dh key is required'),
  auth: z.string().min(1, 'auth secret is required'),
});

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url('Endpoint must be a valid URL'),
  keys: pushSubscriptionKeysSchema,
});

export const hardwareEventTypeSchema = z.enum([
  'paper_jam',
  'out_of_paper',
  'door_open',
  'offline',
  'resumed',
  'low_ink',
]);

export const eventSeveritySchema = z.enum(['info', 'warning', 'error']);

export const printerHardwareEventSchema = z.object({
  printerId: z.string().uuid('Valid printer UUID required'),
  eventType: hardwareEventTypeSchema,
  severity: eventSeveritySchema,
  message: z.string().min(1).max(250),
});

/**
 * Privacy-preserving notification payload schema.
 * STRICT HYGIENE: Never include file names, user personal info, or unencrypted contents.
 */
export const webPushPayloadSchema = z.object({
  title: z.string().min(1).max(100),
  body: z.string().min(1).max(250),
  icon: z.string().optional(),
  badge: z.string().optional(),
  tag: z.string().optional(),
  data: z
    .object({
      jobId: z.string().uuid().optional(),
      printerId: z.string().uuid().optional(),
      url: z.string().optional(),
    })
    .optional(),
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;
export type PrinterHardwareEventInput = z.infer<typeof printerHardwareEventSchema>;
export type WebPushPayloadInput = z.infer<typeof webPushPayloadSchema>;

/**
 * Helper to generate privacy-compliant generic notification messages.
 */
export function createJobStatusPushPayload(
  status: 'claimed' | 'printing' | 'printed' | 'failed',
  jobId: string,
  printerName: string,
  errorMessage?: string
): WebPushPayloadInput {
  switch (status) {
    case 'claimed':
      return {
        title: 'PrintIt',
        body: `Your document was received by ${printerName}.`,
        tag: `job-${jobId}`,
        data: { jobId },
      };
    case 'printing':
      return {
        title: 'PrintIt',
        body: `Printing in progress on ${printerName}...`,
        tag: `job-${jobId}`,
        data: { jobId },
      };
    case 'printed':
      return {
        title: 'PrintIt',
        body: `Your document is printed and ready for pickup!`,
        tag: `job-${jobId}`,
        data: { jobId },
      };
    case 'failed':
      return {
        title: 'PrintIt',
        body: errorMessage
          ? `Print failed: ${errorMessage.slice(0, 80)}`
          : `Print job failed. Please check the printer status.`,
        tag: `job-${jobId}`,
        data: { jobId },
      };
  }
}

export function createPrinterEventPushPayload(
  eventType: z.infer<typeof hardwareEventTypeSchema>,
  printerName: string,
  isOwner: boolean
): WebPushPayloadInput {
  const target = isOwner ? 'Your printer' : printerName;
  switch (eventType) {
    case 'paper_jam':
      return {
        title: 'PrintIt Alert',
        body: `${target} has a paper jam. ${isOwner ? 'Please clear the tray.' : 'Jobs may be delayed.'}`,
        tag: `event-${eventType}`,
      };
    case 'out_of_paper':
      return {
        title: 'PrintIt Alert',
        body: `${target} is out of paper. ${isOwner ? 'Please load paper.' : 'Jobs will resume once paper is added.'}`,
        tag: `event-${eventType}`,
      };
    case 'door_open':
      return {
        title: 'PrintIt Alert',
        body: `${target} cover/door is open.`,
        tag: `event-${eventType}`,
      };
    case 'offline':
      return {
        title: 'PrintIt Alert',
        body: `${target} has gone offline.`,
        tag: `event-${eventType}`,
      };
    case 'resumed':
      return {
        title: 'PrintIt Notice',
        body: `${target} is back online and printing has resumed.`,
        tag: `event-${eventType}`,
      };
    case 'low_ink':
      return {
        title: 'PrintIt Notice',
        body: `${target} reports ink levels are running low.`,
        tag: `event-${eventType}`,
      };
  }
}
