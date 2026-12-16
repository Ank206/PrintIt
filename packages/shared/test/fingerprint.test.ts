import { describe, it, expect } from 'vitest';
import {
  computePublicKeyFingerprint,
  computePublicKeyFingerprintFromBase64,
  verifyPublicKeyFingerprint,
  normalizeCrockford,
  encodeCrockfordFixed,
} from '../src/crypto/fingerprint.js';

/**
 * Fixed cross-language test vectors verified identically against PyNaCl in apps/daemon/tests/test_cross_language.py.
 * Spec: BLAKE2b(publicKeyBytes, digest_size=10, RawEncoder) -> 80 bits -> 16 Crockford Base32 chars (MSB-first, no padding).
 */
export const FINGERPRINT_TEST_VECTORS: Array<{ publicKeyBase64: string; expectedFingerprint: string }> = [
  {
    publicKeyBase64: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
    expectedFingerprint: 'VHWK9YCJ9ENZT5G8',
  },
  {
    publicKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    expectedFingerprint: 'PV4JK2NWXWAG2TY2',
  },
  {
    publicKeyBase64: '//////////////////////////////////////////8=',
    expectedFingerprint: 'EVVTHWS2H62CANKR',
  },
  {
    publicKeyBase64: '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=',
    expectedFingerprint: 'VBGN427J6XZK4V7T',
  },
];

describe('80-Bit Public Key Fingerprints & Crockford Normalization', () => {
  it('matches all cross-language BLAKE2b raw-encoder 16-char test vectors', async () => {
    for (const vec of FINGERPRINT_TEST_VECTORS) {
      const fp = await computePublicKeyFingerprintFromBase64(vec.publicKeyBase64);
      expect(fp).toBe(vec.expectedFingerprint);
      expect(fp).toHaveLength(16);
      expect(await verifyPublicKeyFingerprint(vec.publicKeyBase64, vec.expectedFingerprint)).toBe(true);
    }
  });

  it('preserves leading zero bits cleanly in 80-bit Crockford packing', () => {
    const allZeros = new Uint8Array(10);
    expect(encodeCrockfordFixed(allZeros, 16)).toBe('0000000000000000');

    const oneBit = new Uint8Array(10);
    oneBit[9] = 1;
    expect(encodeCrockfordFixed(oneBit, 16)).toBe('0000000000000001');
  });

  it('normalizes ambiguous O->0 and I/L->1 characters', async () => {
    expect(normalizeCrockford('oIl-10 ab')).toBe('01110AB');
    expect(
      await verifyPublicKeyFingerprint(
        FINGERPRINT_TEST_VECTORS[0].publicKeyBase64,
        'vhwk-9ycj-9enz-t5g8'
      )
    ).toBe(true);
  });

  it('rejects non-32-byte keys and mismatched fingerprints', async () => {
    await expect(computePublicKeyFingerprint(new Uint8Array(16))).rejects.toThrow();
    expect(
      await verifyPublicKeyFingerprint(
        FINGERPRINT_TEST_VECTORS[0].publicKeyBase64,
        FINGERPRINT_TEST_VECTORS[1].expectedFingerprint
      )
    ).toBe(false);
  });
});
