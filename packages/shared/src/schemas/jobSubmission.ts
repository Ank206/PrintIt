import { z } from 'zod';

export const submitPrintJobInputSchema = z.object({
  printerId: z.string().uuid(),
  keyVersion: z.number().int().positive(),
  schemaVersion: z.number().int().positive(),
  wrappedJobKey: z.string().min(1).optional(),
  wrappedJobKeyBase64: z.string().min(1).optional(),
  manifestStoragePath: z.string().min(1),
  fileStoragePaths: z.array(z.string().min(1)).min(1).max(4),
  totalCipherBytes: z.number().int().positive().max(100 * 1024 * 1024), // 100 MB max total
  includePhone: z.boolean().default(false),
}).refine(
  (data) => Boolean(data.wrappedJobKey || data.wrappedJobKeyBase64),
  { message: 'Either wrappedJobKey or wrappedJobKeyBase64 must be provided' }
);

export const submitJobSchema = submitPrintJobInputSchema;

export type SubmitPrintJobInput = z.infer<typeof submitPrintJobInputSchema>;
