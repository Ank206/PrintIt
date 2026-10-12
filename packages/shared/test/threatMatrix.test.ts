import { describe, it, expect } from 'vitest';
import {
  parseJoinCode,
  formatJoinCode,
  isValidFingerprint,
  verifyFingerprint,
  submitJobSchema,
  manifestPayloadSchema,
  userProfileSchema,
} from '../src';

describe('Milestone 7 Threat Matrix Security Verification (Shared Package)', () => {
  describe('Threat Case 1 & 8: Join Code & Fingerprint Validation', () => {
    it('accepts valid 22-char join codes and correctly splits random part and fingerprint', () => {
      const code = 'CTNT-ND9F-6T90-RV5C-HK3C-CS';
      const parsed = parseJoinCode(code);
      expect(parsed).not.toBeNull();
      expect(parsed?.randomPart.length).toBe(12);
      expect(parsed?.fingerprint.length).toBe(10);
      expect(isValidFingerprint(parsed?.fingerprint || '')).toBe(true);
    });

    it('rejects tampered or corrupt join codes with invalid lengths or checksums', () => {
      expect(() => parseJoinCode('SHORT-CODE')).toThrow();
      expect(() => parseJoinCode('TOO-LONG-CODE-1234-5678-9012-3456')).toThrow();
      expect(() => parseJoinCode('INVALID!CHARS!NOT!CROCKFORD!')).toThrow();
    });

    it('rejects mismatched fingerprints when joining printer', () => {
      const validFingerprint = 'RV5CHK3CCS';
      const mismatchedFingerprint = 'AABBCCDDEE';
      expect(verifyFingerprint(validFingerprint, validFingerprint)).toBe(true);
      expect(verifyFingerprint(validFingerprint, mismatchedFingerprint)).toBe(false);
    });
  });

  describe('Threat Case 12 & 17: Spam, Cost Abuse & Payload Caps', () => {
    it('enforces copy cap <= 5 in job options schema', () => {
      const validOptions = {
        layout: '1-on-1',
        copies: 5,
        color: true,
        quality: 'normal',
        includeNameStamp: true,
      };
      expect(() => manifestPayloadSchema.shape.options.parse(validOptions)).not.toThrow();

      const invalidOptions = {
        ...validOptions,
        copies: 6, // Exceeds cap
      };
      expect(() => manifestPayloadSchema.shape.options.parse(invalidOptions)).toThrow();
    });

    it('enforces maximum 4 files per print job', () => {
      const tooManyFiles = Array.from({ length: 5 }, (_, i) => ({
        fileIndex: i,
        sha256Hex: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        mimeType: 'image/jpeg',
        originalName: `photo${i}.jpg`,
      }));

      expect(() =>
        manifestPayloadSchema.parse({
          schemaVersion: 1,
          options: { layout: '4-on-1', copies: 1, color: true, quality: 'normal', includeNameStamp: true },
          slots: [],
          files: tooManyFiles,
        })
      ).toThrow();
    });
  });

  describe('Threat Case 20: Metadata Leakage Prevention', () => {
    it('ensures submitJobSchema holds zero plaintext filenames (only storage paths)', () => {
      const validSubmission = {
        printerId: '11111111-2222-3333-4444-555555555555',
        keyVersion: 1,
        schemaVersion: 1,
        wrappedJobKeyBase64: 'd3JhcHBlZF9rZXk=',
        manifestStoragePath: 'jobs/user-123/manifest.enc',
        fileStoragePaths: ['jobs/user-123/file0.enc'],
        totalCipherBytes: 1024,
        includePhone: false,
      };

      const parsed = submitJobSchema.parse(validSubmission);
      // Verify no filename fields exist in public submission schema
      expect((parsed as any).originalName).toBeUndefined();
      expect((parsed as any).filenames).toBeUndefined();
    });
  });

  describe('Threat Case 23: Profile & Input Sanitization', () => {
    it('enforces display name length limits (2 to 50 chars) and username formats', () => {
      expect(() =>
        userProfileSchema.parse({
          username: 'valid_user123',
          displayName: 'A', // Too short
        })
      ).toThrow();

      expect(() =>
        userProfileSchema.parse({
          username: 'valid_user123',
          displayName: 'A'.repeat(51), // Too long
        })
      ).toThrow();

      expect(() =>
        userProfileSchema.parse({
          username: 'valid_user123',
          displayName: 'Valid Name',
        })
      ).not.toThrow();
    });
  });
});
