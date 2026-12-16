import { describe, it, expect } from 'vitest';
import {
  printerHardwareEventSchema,
  hardwareEventTypeSchema,
  eventSeveritySchema,
} from '../src/index.js';

describe('Realtime Hardware Event Schemas', () => {
  it('validates printer hardware events', () => {
    const event = {
      printerId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
      eventType: 'paper_jam',
      severity: 'error',
      message: 'Paper jammed in tray 1',
    };

    const parsed = printerHardwareEventSchema.safeParse(event);
    expect(parsed.success).toBe(true);
  });

  it('rejects unknown hardware event types', () => {
    const event = {
      printerId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
      eventType: 'exploded',
      severity: 'error',
      message: 'Unknown state',
    };

    const parsed = printerHardwareEventSchema.safeParse(event);
    expect(parsed.success).toBe(false);
  });

  it('rejects invalid printer UUIDs and empty messages', () => {
    const invalidUuid = printerHardwareEventSchema.safeParse({
      printerId: 'not-a-uuid',
      eventType: 'out_of_paper',
      severity: 'warning',
      message: 'Out of paper',
    });
    expect(invalidUuid.success).toBe(false);

    const emptyMessage = printerHardwareEventSchema.safeParse({
      printerId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
      eventType: 'offline',
      severity: 'info',
      message: '',
    });
    expect(emptyMessage.success).toBe(false);
  });

  it('validates supported hardware event types and severities', () => {
    expect(hardwareEventTypeSchema.safeParse('low_ink').success).toBe(true);
    expect(hardwareEventTypeSchema.safeParse('resumed').success).toBe(true);
    expect(eventSeveritySchema.safeParse('warning').success).toBe(true);
    expect(eventSeveritySchema.safeParse('critical').success).toBe(false);
  });
});
