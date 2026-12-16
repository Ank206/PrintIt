export const CRYPTO_CIPHER = 'XChaCha20-Poly1305-IETF';
export const SYMMETRIC_KEY_BYTES = 32;
export const X25519_PUBLIC_KEY_BYTES = 32;
export const X25519_SECRET_KEY_BYTES = 32;
export const XCHACHA20_NONCE_BYTES = 24;
export const FINGERPRINT_LENGTH = 16;

/**
 * Builds deterministic Additional Authenticated Data (AAD) for the encrypted manifest.
 */
export function buildManifestAad(jobId: string, printerId: string): string {
  return `printit:v1:manifest:${jobId}:${printerId}`;
}

/**
 * Builds deterministic Additional Authenticated Data (AAD) for an encrypted file blob.
 */
export function buildFileAad(jobId: string, printerId: string, fileIndex: number): string {
  return `printit:v1:file:${jobId}:${printerId}:${fileIndex}`;
}
