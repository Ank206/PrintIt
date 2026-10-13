import { describe, it, expect, vi } from 'vitest';
import { pureSha256Hex, computeSha256Hex } from '../src/crypto/sha256.js';

describe('SHA-256 (NIST FIPS 180-4 standard & Insecure Context Resilience)', () => {
  it('correctly hashes the empty string (NIST vector)', () => {
    const data = new Uint8Array(0);
    const hash = pureSha256Hex(data);
    expect(hash).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('correctly hashes "abc" (NIST vector)', () => {
    const data = new TextEncoder().encode('abc');
    const hash = pureSha256Hex(data);
    expect(hash).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('correctly hashes multi-block string (NIST vector)', () => {
    const data = new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq');
    const hash = pureSha256Hex(data);
    expect(hash).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  it('works when crypto.subtle is undefined (simulating LAN-over-HTTP on mobile)', async () => {
    const originalSubtle = globalThis.crypto?.subtle;
    try {
      // Simulate mobile browser over HTTP where crypto.subtle is undefined
      Object.defineProperty(globalThis.crypto, 'subtle', {
        value: undefined,
        configurable: true,
      });

      const data = new TextEncoder().encode('mobile-lan-http-test');
      const hash = await computeSha256Hex(data);
      expect(hash).toHaveLength(64);
      expect(hash).toBe(pureSha256Hex(data));
    } finally {
      Object.defineProperty(globalThis.crypto, 'subtle', {
        value: originalSubtle,
        configurable: true,
      });
    }
  });
});
