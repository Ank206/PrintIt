import { z } from 'zod';

export const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB file cap

export const slotCropSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0.01).max(1),
  height: z.number().min(0.01).max(1),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  zoom: z.number().min(1.0).max(10.0),
});

export const manifestSlotSchema = z.object({
  slotIndex: z.number().int().min(0).max(3),
  fileIndex: z.number().int().min(0),
  crop: slotCropSchema,
});

export const manifestFileSchema = z.object({
  fileIndex: z.number().int().min(0),
  originalName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(100),
  cipherSizeBytes: z.number().int().positive(),
  plainSizeBytes: z.number().int().positive().max(MAX_FILE_SIZE_BYTES),
  sha256Hex: z.string().regex(/^[0-9a-f]{64}$/i, 'Must be a 64-character hex SHA-256 hash'),
});

export const manifestPrintOptionsSchema = z.object({
  layout: z.enum(['1-on-1', '2-on-1', '3-on-1', '4-on-1']),
  copies: z.number().int().min(1).max(5),
  color: z.boolean(),
  quality: z.enum(['draft', 'normal', 'high']),
  includeNameStamp: z.boolean(),
});

const basePrintJobManifestSchema = z.object({
  schemaVersion: z.literal(1),
  jobId: z.string().uuid(),
  printerId: z.string().uuid(),
  timestamp: z.number().int().positive(),
  options: manifestPrintOptionsSchema,
  slots: z.array(manifestSlotSchema).min(1).max(4),
  files: z.array(manifestFileSchema).min(1).max(4),
});

export const printJobManifestSchema = Object.assign(
  basePrintJobManifestSchema.refine(
    (data) => {
      // Assert every slot references a valid file index
      const validFileIndices = new Set(data.files.map((f) => f.fileIndex));
      return data.slots.every((s) => validFileIndices.has(s.fileIndex));
    },
    {
      message: 'Every slot must reference a declared fileIndex in the files array',
      path: ['slots'],
    }
  ),
  { shape: basePrintJobManifestSchema.shape }
);

export const manifestPayloadSchema = printJobManifestSchema;

export type PrintJobManifestInput = z.infer<typeof printJobManifestSchema>;
