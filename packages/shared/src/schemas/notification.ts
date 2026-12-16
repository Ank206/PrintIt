import { z } from 'zod';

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

export type PrinterHardwareEventInput = z.infer<typeof printerHardwareEventSchema>;
