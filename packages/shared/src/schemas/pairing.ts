import { z } from 'zod';
import { userCodeSchema, joinCodeSchema } from './joinCode.js';

export const pairingApprovalSchema = z.object({
  userCode: userCodeSchema,
});

export const joinPrinterSchema = z.object({
  joinCode: joinCodeSchema,
});

export const memberActionSchema = z.object({
  membershipId: z.string().uuid(),
  action: z.enum(['approve', 'reject', 'remove']),
});

export type PairingApprovalInput = z.infer<typeof pairingApprovalSchema>;
export type JoinPrinterInput = z.infer<typeof joinPrinterSchema>;
export type MemberActionInput = z.infer<typeof memberActionSchema>;
