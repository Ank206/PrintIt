import { z } from 'zod';

// Unambiguous base32 alphabet (Crockford base32: 0-9, A-Z excluding I, L, O, U)
export const CROCKFORD_BASE32_REGEX = /^[0-9A-HJ-KM-NP-TV-Z]+$/;

export const userCodeSchema = z
  .string()
  .transform((val) => val.replace(/[-\s]/g, '').toUpperCase())
  .refine((val) => val.length === 8 && CROCKFORD_BASE32_REGEX.test(val), {
    message: 'User code must be 8 unambiguous base32 characters (e.g. K7QM-2XPD)',
  });

export const joinCodeSchema = z
  .string()
  .transform((val) => val.replace(/[-\s]/g, '').toUpperCase())
  .refine((val) => val.length === 22 && CROCKFORD_BASE32_REGEX.test(val), {
    message: 'Join code must be 22 characters (12 random secret + 10 fingerprint characters)',
  });

export interface ParsedJoinCode {
  raw: string;
  normalized: string;
  secretPart: string; // 12 characters
  fingerprintPart: string; // 10 characters
  formatted: string; // e.g. XXXX-XXXX-XXXX-XXXX-XXXX-XX
}

export function parseJoinCode(rawCode: string): ParsedJoinCode {
  const normalized = rawCode.replace(/[-\s]/g, '').toUpperCase();
  if (normalized.length !== 22 || !CROCKFORD_BASE32_REGEX.test(normalized)) {
    throw new Error('Invalid join code: must be exactly 22 Crockford Base32 characters');
  }

  const secretPart = normalized.slice(0, 12);
  const fingerprintPart = normalized.slice(12, 22);
  
  // Format into chunks: 4-4-4-4-4-2
  const formatted = [
    normalized.slice(0, 4),
    normalized.slice(4, 8),
    normalized.slice(8, 12),
    normalized.slice(12, 16),
    normalized.slice(16, 20),
    normalized.slice(20, 22),
  ].join('-');

  return {
    raw: rawCode,
    normalized,
    secretPart,
    fingerprintPart,
    formatted,
  };
}

export function formatFingerprint(fingerprint: string): string {
  const clean = fingerprint.replace(/[-\s]/g, '').toUpperCase();
  if (clean.length !== 10) {
    throw new Error('Fingerprint must be 10 characters');
  }
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 10)}`;
}
