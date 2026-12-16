import { getSodium } from './clientEncryption.js';
import { FINGERPRINT_LENGTH } from './constants.js';

export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CROCKFORD_BASE32_REGEX = /^[0-9A-HJKMNP-TV-Z]+$/;
export const FINGERPRINT_DIGEST_BYTES = 10; // 80 bits (16 * 5 = 80, exact packing)

/**
 * Normalizes Crockford Base32 input identically across TS, Python, and Edge Functions:
 * - Strips hyphens and whitespace
 * - Uppercases
 * - Maps ambiguous look-alikes: O -> 0, I -> 1, L -> 1
 */
export function normalizeCrockford(raw: string): string {
  return raw
    .replace(/[-\s]/g, '')
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

/**
 * Encodes an unsigned big-endian byte buffer into fixed-width Crockford Base32.
 * Preserves leading zeros so 10 bytes (80 bits) always map 1-to-1 to 16 characters.
 */
export function encodeCrockfordFixed(bytes: Uint8Array, charLength: number): string {
  let value = 0n;
  for (const b of bytes) {
    value = (value << 8n) | BigInt(b);
  }
  const chars = new Array<string>(charLength);
  for (let i = charLength - 1; i >= 0; i--) {
    const rem = Number(value & 31n);
    chars[i] = CROCKFORD_ALPHABET[rem];
    value >>= 5n;
  }
  return chars.join('');
}

/**
 * Computes the 16-character (80-bit) BLAKE2b public key fingerprint from raw 32-byte X25519 public key bytes.
 */
export async function computePublicKeyFingerprint(publicKeyBytes: Uint8Array): Promise<string> {
  if (publicKeyBytes.length !== 32) {
    throw new Error(`Expected 32-byte X25519 public key, got ${publicKeyBytes.length} bytes.`);
  }
  const sodium = await getSodium();
  const digest = sodium.crypto_generichash(FINGERPRINT_DIGEST_BYTES, publicKeyBytes);
  return encodeCrockfordFixed(digest, FINGERPRINT_LENGTH);
}

/**
 * Computes the 16-character (80-bit) BLAKE2b fingerprint from a base64-encoded X25519 public key.
 */
export async function computePublicKeyFingerprintFromBase64(publicKeyBase64: string): Promise<string> {
  const sodium = await getSodium();
  const bytes = sodium.from_base64(publicKeyBase64.trim(), sodium.base64_variants.ORIGINAL);
  return computePublicKeyFingerprint(bytes);
}

/**
 * Verifies a base64-encoded X25519 public key against an expected 16-char Crockford fingerprint.
 */
export async function verifyPublicKeyFingerprint(
  publicKeyBase64: string,
  expectedFingerprint: string
): Promise<boolean> {
  const cleanExpected = normalizeCrockford(expectedFingerprint);
  if (cleanExpected.length !== FINGERPRINT_LENGTH || !CROCKFORD_BASE32_REGEX.test(cleanExpected)) {
    return false;
  }
  const actual = await computePublicKeyFingerprintFromBase64(publicKeyBase64);
  return actual === cleanExpected;
}
