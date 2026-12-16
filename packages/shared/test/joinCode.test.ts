import { describe, it, expect } from 'vitest';
import {
  parseJoinCode,
  formatFingerprint,
  userCodeSchema,
  joinCodeSchema,
  computeJoinCodeHash,
  normalizeCrockford,
} from '../src/schemas/joinCode.js';

describe('Join Code & Pairing Code Parsing (28-char / 80-bit)', () => {
  const validSecretPart = '7K9M2XP4W6NB'; // 12 chars (60 bits)
  const validFingerprintPart = 'VHWK9YCJ9ENZT5G8'; // 16 chars (80 bits)
  const validJoinCode = `${validSecretPart}${validFingerprintPart}`; // 28 chars

  it('correctly parses an unformatted 28-character join code', () => {
    const parsed = parseJoinCode(validJoinCode);
    expect(parsed.normalized).toBe(validJoinCode);
    expect(parsed.secretPart).toBe(validSecretPart);
    expect(parsed.fingerprintPart).toBe(validFingerprintPart);
    expect(parsed.formatted).toBe('7K9M-2XP4-W6NB-VHWK-9YCJ-9ENZ-T5G8');
  });

  it('handles dashed, lowercased, and ambiguous O/I/L characters identically', () => {
    const messyCode = '7k9m-2xp4-w6nb-vhwk-9ycj-9enz-t5g8';
    const parsed = parseJoinCode(messyCode);
    expect(parsed.normalized).toBe(validJoinCode);

    // O -> 0, I -> 1, L -> 1
    const typoCode = 'OK9M-2XP4-I6NL-VHWK-9YCJ-9ENZ-T5G8';
    const normalizedParsed = parseJoinCode(typoCode);
    expect(normalizedParsed.secretPart).toBe('0K9M2XP416N1');
    expect(normalizeCrockford('o-i-l')).toBe('011');
  });

  it('rejects join codes with forbidden characters (e.g. U or punctuation)', () => {
    expect(() => parseJoinCode('7K9M2XP4W6NBUUUUVHWK9YCJ9ENZ')).toThrow();
    expect(() => joinCodeSchema.parse('7K9M2XP4W6NB!@#$VHWK9YCJ9ENZ')).toThrow();
  });

  it('rejects join codes with incorrect length (including legacy 22-char codes)', () => {
    expect(() => parseJoinCode('SHORT-CODE')).toThrow();
    expect(() => parseJoinCode('7K9M2XP4W6NBABCDEF1234')).toThrow();
  });

  it('formats 16-char fingerprints into readable 4-char groups', () => {
    const formatted = formatFingerprint('VHWK9YCJ9ENZT5G8');
    expect(formatted).toBe('VHWK-9YCJ-9ENZ-T5G8');
  });

  it('validates 8-character user pairing codes with typo normalization', () => {
    const validUserCode = 'K7QM-2XPD';
    expect(userCodeSchema.parse(validUserCode)).toBe('K7QM2XPD');
    expect(userCodeSchema.parse('k7qm-oxpi')).toBe('K7QM0XP1');
    expect(() => userCodeSchema.parse('SHORT')).toThrow();
    expect(() => userCodeSchema.parse('BAD-UUUU')).toThrow();
  });

  it('computes deterministic SHA-256 hash without crypto.subtle dependency', async () => {
    const hash = await computeJoinCodeHash(validFingerprintPart, validSecretPart);
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const hash2 = await computeJoinCodeHash('vhwk-9ycj-9enz-t5g8', '7k9m-2xp4-w6nb');
    expect(hash2).toBe(hash);
  });
});
