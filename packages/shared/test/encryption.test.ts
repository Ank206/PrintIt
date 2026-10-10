import { describe, it, expect } from 'vitest';
import { getSodium, encryptPrintJob, decryptPrintJob } from '../src/crypto/clientEncryption.js';

describe('Client E2EE Pipeline (libsodium XChaCha20-Poly1305 + X25519 Sealed Box)', () => {
  it('encrypts and successfully decrypts files and manifest', async () => {
    const sodium = await getSodium();

    // 1. Generate printer X25519 keypair
    const printerKeypair = sodium.crypto_box_keypair();
    const printerPublicKeyBase64 = sodium.to_base64(
      printerKeypair.publicKey,
      sodium.base64_variants.ORIGINAL
    );
    const printerPrivateKeyBase64 = sodium.to_base64(
      printerKeypair.privateKey,
      sodium.base64_variants.ORIGINAL
    );

    // 2. Prepare sample test data
    const jobId = '11111111-2222-3333-4444-555555555555';
    const printerId = '99999999-8888-7777-6666-555555555555';
    const samplePhotoData = new TextEncoder().encode('Hello PrintIt! High Resolution Photo Bytes');

    // 3. Encrypt print job
    const encryptedPayload = await encryptPrintJob({
      jobId,
      printerId,
      printerPublicKeyBase64,
      options: {
        layout: '2-on-1',
        copies: 1,
        color: true,
        quality: 'high',
        includeNameStamp: true,
      },
      slots: [
        {
          slotIndex: 0,
          fileIndex: 0,
          crop: { x: 0, y: 0, width: 1, height: 1, rotation: 0, zoom: 1 },
        },
      ],
      files: [
        {
          fileIndex: 0,
          originalName: 'test_photo.jpg',
          mimeType: 'image/jpeg',
          data: samplePhotoData,
        },
      ],
    });

    expect(encryptedPayload.wrappedJobKeyBase64).toBeDefined();
    expect(encryptedPayload.encryptedFiles.length).toBe(1);

    // 4. Decrypt print job
    const decrypted = await decryptPrintJob({
      jobId,
      printerId,
      printerPrivateKeyBase64,
      wrappedJobKeyBase64: encryptedPayload.wrappedJobKeyBase64,
      encryptedManifestBytes: encryptedPayload.encryptedManifestBytes,
      encryptedFiles: encryptedPayload.encryptedFiles.map((f) => ({
        fileIndex: f.fileIndex,
        encryptedBytes: f.encryptedBytes,
      })),
    });

    expect(decrypted.manifest.options.layout).toBe('2-on-1');
    expect(decrypted.files.get(0)).toBeDefined();
    expect(new TextDecoder().decode(decrypted.files.get(0))).toBe(
      'Hello PrintIt! High Resolution Photo Bytes'
    );
  });

  it('rejects decryption when AAD is tampered (e.g. wrong jobId or printerId)', async () => {
    const sodium = await getSodium();
    const keypair = sodium.crypto_box_keypair();
    const pkBase64 = sodium.to_base64(keypair.publicKey, sodium.base64_variants.ORIGINAL);
    const skBase64 = sodium.to_base64(keypair.privateKey, sodium.base64_variants.ORIGINAL);

    const payload = await encryptPrintJob({
      jobId: 'job-aaa',
      printerId: 'printer-xxx',
      printerPublicKeyBase64: pkBase64,
      options: {
        layout: '1-on-1',
        copies: 1,
        color: false,
        quality: 'normal',
        includeNameStamp: false,
      },
      slots: [
        {
          slotIndex: 0,
          fileIndex: 0,
          crop: { x: 0, y: 0, width: 1, height: 1, rotation: 0, zoom: 1 },
        },
      ],
      files: [
        {
          fileIndex: 0,
          originalName: 'doc.pdf',
          mimeType: 'application/pdf',
          data: new Uint8Array([1, 2, 3, 4, 5]),
        },
      ],
    });

    // Attempt decrypting with different jobId (AAD mismatch)
    await expect(
      decryptPrintJob({
        jobId: 'job-ATTACKER-SPOOFED',
        printerId: 'printer-xxx',
        printerPrivateKeyBase64: skBase64,
        wrappedJobKeyBase64: payload.wrappedJobKeyBase64,
        encryptedManifestBytes: payload.encryptedManifestBytes,
        encryptedFiles: payload.encryptedFiles,
      })
    ).rejects.toThrow();
  });
});
