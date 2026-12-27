import { z } from 'zod';
import { HttpError } from '../http-error.js';

const quotaMessages = new Map<string, string>([
    ['ai_chat_daily_tokens', 'The chatbot has insufficient daily chat and retrieval tokens.'],
    ['ai_knowledge_daily_tokens', 'The chatbot has insufficient daily knowledge indexing tokens.'],
    ['ai_catalog_daily_tokens', 'The chatbot has insufficient daily catalog embedding tokens.'],
    ['ai_chatbot_monthly_usd', 'The chatbot has insufficient monthly spending allowance.'],
    ['ai_emergency_monthly_usd', 'The global emergency spending limit has been reached. Contact the operator.'],
    ['ai_policy_missing', 'Ask the operator to configure AI pricing and spending limits.'],
    ['knowledge_embedding_rate_exhausted', 'The chatbot reached its limit of 12 embedding requests per minute.'],
    ['chat_test_rate_limit', 'The chatbot reached its request limit for this minute.'],
    ['widget_rate', 'The widget reached its request limit.'],
    ['chat_test_conversation_limit', 'This conversation reached its message limit. Start a new conversation.'],
    ['chat_test_thread_limit', 'You reached the limit of 20 open test conversations for this chatbot. Close a test to continue.'],
]);
const denial = z.object({
    retryAt: z.iso.datetime().nullish(),
    windowResetAt: z.iso.datetime().optional(),
    requestedTokens: z.number().int().positive().optional(),
    requestedUsd: z.number().nonnegative().optional(),
    limit: z.number().int().positive().optional(),
});

export function chatQuotaError(reason?: string, detail?: string) {
    const code = reason && quotaMessages.has(reason) ? reason : 'ai_limit';
    let raw: unknown;
    try { if (detail && detail.length <= 4096) raw = JSON.parse(detail); }
    catch { /* PostgREST may return plain-text details. */ }
    const parsed = denial.safeParse(raw);
    const data = parsed.success ? parsed.data : undefined;
    const retryAt = data?.retryAt ?? data?.windowResetAt;
    const retryAfterSeconds = retryAt ? Math.max(1, Math.ceil((Date.parse(retryAt) - Date.now()) / 1000)) : undefined;
    const message = quotaMessages.get(code) ?? 'Check the chatbot limits and retry later.';
    const action = data?.retryAt === null ? ' Reduce the request size or increase the applicable limit.' : '';
    return new HttpError(code === 'ai_policy_missing' ? 503 : 429, message + action, {
        code, retryAt, retryAfterSeconds, requestedTokens: data?.requestedTokens, requestedUsd: data?.requestedUsd,
    });
}
