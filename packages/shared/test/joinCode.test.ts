import { describe, it, expect } from 'vitest';
import { parseJoinCode, formatFingerprint, userCodeSchema, joinCodeSchema } from '../src/schemas/joinCode.js';

describe('Join Code & Pairing Code Parsing', () => {
  const validSecretPart = '7K9M2XP4W6NB'; // 12 chars
  const validFingerprintPart = 'ABCDEF1234'; // 10 chars
  const validJoinCode = `${validSecretPart}${validFingerprintPart}`; // 22 chars

  it('correctly parses an unformatted 22-character join code', () => {
    const parsed = parseJoinCode(validJoinCode);
    expect(parsed.normalized).toBe(validJoinCode);
    expect(parsed.secretPart).toBe(validSecretPart);
    expect(parsed.fingerprintPart).toBe(validFingerprintPart);
    expect(parsed.formatted).toBe('7K9M-2XP4-W6NB-ABCD-EF12-34');
  });

  it('handles dashed and lowercased join codes', () => {
    const dashedCode = '7k9m-2xp4-w6nb-abcd-ef12-34';
    const parsed = parseJoinCode(dashedCode);
    expect(parsed.normalized).toBe(validJoinCode);
    expect(parsed.secretPart).toBe(validSecretPart);
    expect(parsed.fingerprintPart).toBe(validFingerprintPart);
  });

  it('rejects join codes with invalid characters (e.g. ambiguous I, L, O, U)', () => {
    expect(() => parseJoinCode('7K9M2XP4W6NBABCDEFI123')).to.throw();
  });

  it('rejects join codes with incorrect length', () => {
    expect(() => parseJoinCode('SHORT-CODE')).to.throw();
  });

  it('formats 10-char fingerprints into readable chunks', () => {
    const formatted = formatFingerprint('ABCDEF1234');
    expect(formatted).toBe('ABCD-EF12-34');
  });

  it('validates 8-character user pairing codes', () => {
    const validUserCode = 'K7QM-2XPD';
    const parsed = userCodeSchema.parse(validUserCode);
    expect(parsed).toBe('K7QM2XPD');

    expect(() => userCodeSchema.parse('TOO-SHORT')).to.throw();
  });
});
