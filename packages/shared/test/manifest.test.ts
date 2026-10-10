import { describe, it, expect } from 'vitest';
import { printJobManifestSchema, MAX_FILE_SIZE_BYTES } from '../src/schemas/manifest.js';

describe('Manifest Schema Validation', () => {
  const validManifest = {
    schemaVersion: 1,
    jobId: 'a3d0b284-9c44-4b5b-a612-bf9e69123456',
    printerId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    timestamp: 1773229600,
    options: {
      layout: '4-on-1' as const,
      copies: 2,
      color: true,
      quality: 'normal' as const,
      includeNameStamp: true,
    },
    slots: [
      {
        slotIndex: 0,
        fileIndex: 0,
        crop: { x: 0, y: 0, width: 1, height: 1, rotation: 0 as const, zoom: 1.0 },
      },
      {
        slotIndex: 1,
        fileIndex: 1,
        crop: { x: 0, y: 0, width: 0.8, height: 0.8, rotation: 90 as const, zoom: 1.2 },
      },
    ],
    files: [
      {
        fileIndex: 0,
        originalName: 'photo1.jpg',
        mimeType: 'image/jpeg',
        cipherSizeBytes: 1048576,
        plainSizeBytes: 1048500,
        sha256Hex: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      },
      {
        fileIndex: 1,
        originalName: 'photo2.png',
        mimeType: 'image/png',
        cipherSizeBytes: 2097152,
        plainSizeBytes: 2097000,
        sha256Hex: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      },
    ],
  };

  it('accepts a fully compliant manifest', () => {
    const result = printJobManifestSchema.safeParse(validManifest);
    expect(result.success).toBe(true);
  });

  it('rejects files exceeding the 25 MB cap', () => {
    const oversizedManifest = {
      ...validManifest,
      files: [
        {
          ...validManifest.files[0],
          plainSizeBytes: MAX_FILE_SIZE_BYTES + 1,
        },
        validManifest.files[1],
      ],
    };

    const result = printJobManifestSchema.safeParse(oversizedManifest);
    expect(result.success).toBe(false);
  });

  it('rejects copy counts above 5', () => {
    const invalidCopies = {
      ...validManifest,
      options: {
        ...validManifest.options,
        copies: 6,
      },
    };

    const result = printJobManifestSchema.safeParse(invalidCopies);
    expect(result.success).toBe(false);
  });

  it('rejects slots referencing undeclared file indices', () => {
    const orphanedSlot = {
      ...validManifest,
      slots: [
        {
          slotIndex: 0,
          fileIndex: 99, // fileIndex 99 does not exist in files array
          crop: { x: 0, y: 0, width: 1, height: 1, rotation: 0 as const, zoom: 1.0 },
        },
      ],
    };

    const result = printJobManifestSchema.safeParse(orphanedSlot);
    expect(result.success).toBe(false);
  });

  it('rejects corrupt or non-64-char SHA-256 hashes', () => {
    const badHash = {
      ...validManifest,
      files: [
        {
          ...validManifest.files[0],
          sha256Hex: 'not-a-valid-sha256-hash',
        },
      ],
    };

    const result = printJobManifestSchema.safeParse(badHash);
    expect(result.success).toBe(false);
  });
});
