import { z } from 'zod';

export const submitPrintJobInputSchema = z.object({
  printerId: z.string().uuid(),
  keyVersion: z.number().int().positive(),
  schemaVersion: z.number().int().positive(),
  wrappedJobKey: z.string().min(1),
  manifestStoragePath: z.string().min(1),
  fileStoragePaths: z.array(z.string().min(1)).min(1).max(4),
  totalCipherBytes: z.number().int().positive().max(100 * 1024 * 1024), // 100 MB max total
  includePhone: z.boolean().default(false),
});

export type SubmitPrintJobInput = z.infer<typeof submitPrintJobInputSchema>;
