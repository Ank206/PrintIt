import { describe, it, expect } from 'vitest';
import {
  pushSubscriptionSchema,
  printerHardwareEventSchema,
  webPushPayloadSchema,
  createJobStatusPushPayload,
  createPrinterEventPushPayload,
} from '../src/index.js';

describe('Notification Schemas & Privacy Hygiene', () => {
  it('validates a standard W3C Web Push subscription', () => {
    const validSubscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sample-token-12345',
      keys: {
        p256dh: 'BNcRdreALRFXTkOOUHK18D25u5zXPTuYPb61zMmRt244GH+P592BIkNM4h',
        auth: 'tBHItDaAvaFsQ1Nq0VAQRg==',
      },
    };

    const parsed = pushSubscriptionSchema.safeParse(validSubscription);
    expect(parsed.success).toBe(true);
  });

  it('rejects invalid push subscription URLs', () => {
    const invalidSubscription = {
      endpoint: 'not-a-valid-url',
      keys: {
        p256dh: 'BNcRdreALRFXTkOOUHK18D25u5zXPTuYPb61zMmRt244GH',
        auth: 'tBHItDaAvaFsQ1Nq0VAQRg==',
      },
    };

    const parsed = pushSubscriptionSchema.safeParse(invalidSubscription);
    expect(parsed.success).toBe(false);
  });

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

  it('enforces privacy hygiene on job status push payload (no filenames, no PII)', () => {
    const payload = createJobStatusPushPayload(
      'printed',
      'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
      'Epson L380'
    );

    expect(payload.title).toBe('PrintIt');
    expect(payload.body).toContain('ready for pickup');
    // Ensure no secret names or unencrypted references
    expect(payload.body).not.toContain('.pdf');
    expect(payload.body).not.toContain('.jpg');

    const validated = webPushPayloadSchema.safeParse(payload);
    expect(validated.success).toBe(true);
  });

  it('routes printer alert appropriately for owner vs delayed users', () => {
    const ownerPayload = createPrinterEventPushPayload('paper_jam', 'Epson L380', true);
    expect(ownerPayload.body).toContain('Please clear the tray');

    const userPayload = createPrinterEventPushPayload('paper_jam', 'Epson L380', false);
    expect(userPayload.body).toContain('Jobs may be delayed');
  });
});
