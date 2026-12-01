import { z } from 'zod';

const tokens = z.number().int().nonnegative();
const balance = z.object({
    budget: tokens, accounted: tokens, pending: tokens, finalized: tokens,
    actual: tokens, remaining: tokens, estimatedUsd: z.number().nonnegative(),
});
export const aiQuotaSnapshot = z.object({
    resetAt: z.iso.datetime(), requestedTokens: tokens.nullable(),
    chatbot: balance, projectBudget: tokens, project: balance.nullable(),
});
export type AiQuotaSnapshot = z.infer<typeof aiQuotaSnapshot>;
