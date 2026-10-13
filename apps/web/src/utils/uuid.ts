/**
 * Universally safe UUID v4 generator for application-level identifiers (jobs, slots, toasts).
 *
 * NOTE: This is an identifier helper only. Cryptographic keys and nonces must NEVER
 * use this helper and must always be generated via Libsodium's randombytes functions.
 */
export function safeRandomUUID(): string {
  const gCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;

  if (gCrypto) {
    if (typeof gCrypto.randomUUID === 'function') {
      return gCrypto.randomUUID();
    }

    if (typeof gCrypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      gCrypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40; // RFC 4122 version 4
      bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant 10
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }

  throw new Error(
    'Secure random number generation is not supported in this environment: crypto.getRandomValues is unavailable.'
  );
}
