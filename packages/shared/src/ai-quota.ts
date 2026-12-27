import { z } from 'zod';

const tokens = z.number().int().nonnegative();
const usd = z.number().nonnegative();
const balance = z.object({
    budget: tokens, accounted: tokens, pending: tokens, finalized: tokens,
    actual: tokens, remaining: tokens, unknown: tokens, estimatedUsd: usd,
});
export const aiQuotaSnapshot = z.object({
    resetAt: z.iso.datetime(), monthlyResetAt: z.iso.datetime(),
    monthlyUsd: usd, accountedUsd: usd,
    chatbot: balance, knowledge: balance, catalog: balance,
});
export type AiQuotaSnapshot = z.infer<typeof aiQuotaSnapshot>;
