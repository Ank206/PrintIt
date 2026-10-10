import sodium from 'libsodium-wrappers';
import { PrintJobManifest, ManifestPrintOptions, ManifestSlot } from '../types/index.js';
import { buildManifestAad, buildFileAad, XCHACHA20_NONCE_BYTES } from './constants.js';

export interface RawFileToEncrypt {
  fileIndex: number;
  originalName: string;
  mimeType: string;
  data: Uint8Array;
}

export interface EncryptedFileResult {
  fileIndex: number;
  originalName: string;
  mimeType: string;
  encryptedBytes: Uint8Array; // 24-byte nonce + ciphertext + 16-byte tag
  cipherSizeBytes: number;
  plainSizeBytes: number;
  sha256Hex: string;
}

export interface EncryptedJobPayload {
  jobId: string;
  printerId: string;
  wrappedJobKeyBase64: string;
  encryptedManifestBytes: Uint8Array; // 24-byte nonce + ciphertext + 16-byte tag
  encryptedFiles: EncryptedFileResult[];
  manifest: PrintJobManifest;
}

/**
 * Computes standard SHA-256 hex string using native Web Crypto (supported in all browsers & Node).
 */
export async function computeSha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as any);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Initializes and returns the libsodium library instance.
 */
export async function getSodium() {
  await sodium.ready;
  return sodium;
}

/**
 * Encrypts an entire print job client-side:
 * 1. Generates ephemeral 32-byte symmetric job key.
 * 2. Encrypts each file with XChaCha20-Poly1305 binding jobId + printerId + index as AAD.
 * 3. Calculates per-file SHA-256 integrity hashes.
 * 4. Builds and encrypts the manifest with XChaCha20-Poly1305 binding jobId + printerId as AAD.
 * 5. Wraps the 32-byte symmetric key with X25519 sealed box using printer's public key.
 */
export async function encryptPrintJob(params: {
  jobId: string;
  printerId: string;
  printerPublicKeyBase64: string;
  options: ManifestPrintOptions;
  slots: ManifestSlot[];
  files: RawFileToEncrypt[];
}): Promise<EncryptedJobPayload> {
  const sodium = await getSodium();

  // 1. Generate 32-byte symmetric key
  const jobKey = sodium.randombytes_buf(32);

  // 2. Wrap job key using X25519 Sealed Box
  const printerPublicKey = sodium.from_base64(
    params.printerPublicKeyBase64,
    sodium.base64_variants.ORIGINAL
  );
  const wrappedKeyBytes = sodium.crypto_box_seal(jobKey, printerPublicKey);
  const wrappedJobKeyBase64 = sodium.to_base64(
    wrappedKeyBytes,
    sodium.base64_variants.ORIGINAL
  );

  // 3. Encrypt each file & calculate SHA-256
  const encryptedFiles: EncryptedFileResult[] = [];
  const manifestFilesList: PrintJobManifest['files'] = [];

  for (const f of params.files) {
    // SHA-256 hash of plaintext
    const sha256Hex = await computeSha256Hex(f.data);

    // XChaCha20-Poly1305 encryption
    const nonce = sodium.randombytes_buf(XCHACHA20_NONCE_BYTES);
    const aad = sodium.from_string(buildFileAad(params.jobId, params.printerId, f.fileIndex));
    const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      f.data,
      aad,
      null,
      nonce,
      jobKey
    );

    // Combine nonce (24 bytes) + ciphertext
    const combined = new Uint8Array(nonce.length + ciphertext.length);
    combined.set(nonce, 0);
    combined.set(ciphertext, nonce.length);

    encryptedFiles.push({
      fileIndex: f.fileIndex,
      originalName: f.originalName,
      mimeType: f.mimeType,
      encryptedBytes: combined,
      cipherSizeBytes: combined.length,
      plainSizeBytes: f.data.length,
      sha256Hex,
    });

    manifestFilesList.push({
      fileIndex: f.fileIndex,
      originalName: f.originalName,
      mimeType: f.mimeType,
      cipherSizeBytes: combined.length,
      plainSizeBytes: f.data.length,
      sha256Hex,
    });
  }

  // 4. Build manifest
  const manifest: PrintJobManifest = {
    schemaVersion: 1,
    jobId: params.jobId,
    printerId: params.printerId,
    timestamp: Math.floor(Date.now() / 1000),
    options: params.options,
    slots: params.slots,
    files: manifestFilesList,
  };

  // 5. Encrypt manifest
  const manifestBytes = sodium.from_string(JSON.stringify(manifest));
  const manifestNonce = sodium.randombytes_buf(XCHACHA20_NONCE_BYTES);
  const manifestAad = sodium.from_string(buildManifestAad(params.jobId, params.printerId));
  const manifestCiphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    manifestBytes,
    manifestAad,
    null,
    manifestNonce,
    jobKey
  );

  const encryptedManifestBytes = new Uint8Array(manifestNonce.length + manifestCiphertext.length);
  encryptedManifestBytes.set(manifestNonce, 0);
  encryptedManifestBytes.set(manifestCiphertext, manifestNonce.length);

  return {
    jobId: params.jobId,
    printerId: params.printerId,
    wrappedJobKeyBase64,
    encryptedManifestBytes,
    encryptedFiles,
    manifest,
  };
}

/**
 * Decrypts a print job payload (used in verification tests and test vectors).
 */
export async function decryptPrintJob(params: {
  jobId: string;
  printerId: string;
  printerPrivateKeyBase64: string;
  wrappedJobKeyBase64: string;
  encryptedManifestBytes: Uint8Array;
  encryptedFiles: { fileIndex: number; encryptedBytes: Uint8Array }[];
}): Promise<{ manifest: PrintJobManifest; files: Map<number, Uint8Array> }> {
  const sodium = await getSodium();

  const sk = sodium.from_base64(params.printerPrivateKeyBase64, sodium.base64_variants.ORIGINAL);
  const wrappedKeyBytes = sodium.from_base64(
    params.wrappedJobKeyBase64,
    sodium.base64_variants.ORIGINAL
  );

  // 1. Unwrap symmetric key
  // For sealed boxes, sodium needs public key derived from private key
  const pk = sodium.crypto_scalarmult_base(sk);
  const jobKey = sodium.crypto_box_seal_open(wrappedKeyBytes, pk, sk);

  // 2. Decrypt manifest
  const manifestNonce = params.encryptedManifestBytes.slice(0, XCHACHA20_NONCE_BYTES);
  const manifestCiphertext = params.encryptedManifestBytes.slice(XCHACHA20_NONCE_BYTES);
  const manifestAad = sodium.from_string(buildManifestAad(params.jobId, params.printerId));

  const decryptedManifestBytes = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
    null,
    manifestCiphertext,
    manifestAad,
    manifestNonce,
    jobKey
  );
  const manifest: PrintJobManifest = JSON.parse(sodium.to_string(decryptedManifestBytes));

  // 3. Decrypt files & verify integrity
  const filesMap = new Map<number, Uint8Array>();
  for (const f of params.encryptedFiles) {
    const fileNonce = f.encryptedBytes.slice(0, XCHACHA20_NONCE_BYTES);
    const fileCiphertext = f.encryptedBytes.slice(XCHACHA20_NONCE_BYTES);
    const fileAad = sodium.from_string(buildFileAad(params.jobId, params.printerId, f.fileIndex));

    const plainBytes = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      fileCiphertext,
      fileAad,
      fileNonce,
      jobKey
    );

    // Verify SHA-256 against manifest
    const calculatedHash = await computeSha256Hex(plainBytes);
    const manifestFileEntry = manifest.files.find((mf) => mf.fileIndex === f.fileIndex);
    if (!manifestFileEntry) {
      throw new Error(`Integrity error: fileIndex ${f.fileIndex} not found in manifest`);
    }
    if (calculatedHash !== manifestFileEntry.sha256Hex) {
      throw new Error(`Integrity error: SHA-256 mismatch for fileIndex ${f.fileIndex}`);
    }

    filesMap.set(f.fileIndex, plainBytes);
  }

  return { manifest, files: filesMap };
}
