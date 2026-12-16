import { z } from 'zod';
import { computeSha256Hex } from '../crypto/sha256.js';
import { FINGERPRINT_LENGTH } from '../crypto/constants.js';
import {
  CROCKFORD_BASE32_REGEX,
  normalizeCrockford,
} from '../crypto/fingerprint.js';

export { CROCKFORD_BASE32_REGEX, normalizeCrockford };

export const USER_CODE_LENGTH = 8;
export const SECRET_PART_LENGTH = 12;
export const FINGERPRINT_PART_LENGTH = FINGERPRINT_LENGTH; // 16 chars (80 bits)
export const JOIN_CODE_LENGTH = SECRET_PART_LENGTH + FINGERPRINT_PART_LENGTH; // 28 chars

export const userCodeSchema = z
  .string()
  .transform((val) => normalizeCrockford(val))
  .refine((val) => val.length === USER_CODE_LENGTH && CROCKFORD_BASE32_REGEX.test(val), {
    message: 'User code must be 8 unambiguous Crockford base32 characters (e.g. K7QM-2XPD)',
  });

export const joinCodeSchema = z
  .string()
  .transform((val) => normalizeCrockford(val))
  .refine((val) => val.length === JOIN_CODE_LENGTH && CROCKFORD_BASE32_REGEX.test(val), {
    message: 'Join code must be 28 characters (12 random secret + 16 fingerprint characters)',
  });

export interface ParsedJoinCode {
  raw: string;
  normalized: string;
  secretPart: string; // 12 characters
  randomPart: string; // Alias for secretPart
  fingerprintPart: string; // 16 characters
  fingerprint: string; // Alias for fingerprintPart
  formatted: string; // e.g. XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
}

export function parseJoinCode(rawCode: string): ParsedJoinCode {
  const normalized = normalizeCrockford(rawCode);
  if (normalized.length !== JOIN_CODE_LENGTH || !CROCKFORD_BASE32_REGEX.test(normalized)) {
    throw new Error('Invalid join code: must be exactly 28 Crockford Base32 characters');
  }

  const secretPart = normalized.slice(0, SECRET_PART_LENGTH);
  const fingerprintPart = normalized.slice(SECRET_PART_LENGTH, JOIN_CODE_LENGTH);

  // Format into 4-character groups: XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
  const formatted = [
    normalized.slice(0, 4),
    normalized.slice(4, 8),
    normalized.slice(8, 12),
    normalized.slice(12, 16),
    normalized.slice(16, 20),
    normalized.slice(20, 24),
    normalized.slice(24, 28),
  ].join('-');

  return {
    raw: rawCode,
    normalized,
    secretPart,
    randomPart: secretPart,
    fingerprintPart,
    fingerprint: fingerprintPart,
    formatted,
  };
}

export function formatFingerprint(fingerprint: string): string {
  const clean = normalizeCrockford(fingerprint);
  if (clean.length !== FINGERPRINT_PART_LENGTH || !CROCKFORD_BASE32_REGEX.test(clean)) {
    throw new Error(`Fingerprint must be ${FINGERPRINT_PART_LENGTH} Crockford characters`);
  }
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}`;
}

export function isValidFingerprint(fingerprint: string): boolean {
  const clean = normalizeCrockford(fingerprint);
  return clean.length === FINGERPRINT_PART_LENGTH && CROCKFORD_BASE32_REGEX.test(clean);
}

export function verifyFingerprint(expected: string, candidate: string): boolean {
  const cleanA = normalizeCrockford(expected);
  const cleanB = normalizeCrockford(candidate);
  return (
    cleanA === cleanB &&
    cleanA.length === FINGERPRINT_PART_LENGTH &&
    CROCKFORD_BASE32_REGEX.test(cleanA)
  );
}

export function formatJoinCode(rawCode: string): string {
  try {
    const p = parseJoinCode(rawCode);
    return p.formatted;
  } catch {
    return rawCode;
  }
}

/**
 * Legacy deterministic SHA-256 helper retained for offline utility compatibility.
 * Production join verification uses server-side HMAC-SHA256 in the join-printer Edge Function.
 */
export async function computeJoinCodeHash(fingerprint: string, secretPart: string): Promise<string> {
  const cleanFp = normalizeCrockford(fingerprint);
  const cleanSec = normalizeCrockford(secretPart);
  const data = new TextEncoder().encode(`${cleanFp}:${cleanSec}`);
  return computeSha256Hex(data);
}
