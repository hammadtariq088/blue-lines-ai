import { aiQuotaSnapshot } from '@blue-lines/shared';
import { z } from 'zod';
import { HttpError } from '../http-error.js';

const quotaMessages = new Map<string, string>([
    ['chat_test_project_budget_exhausted', 'The requested tokens exceed the remaining project daily budget.'],
    ['chat_test_chatbot_budget_exhausted', 'The requested tokens exceed the remaining chatbot daily budget.'],
    ['chat_test_both_budgets_exhausted', 'The requested tokens exceed both remaining daily budgets.'],
    ['knowledge_project_budget_exhausted', 'Retrieval exceeds the remaining project daily budget.'],
    ['knowledge_chatbot_budget_exhausted', 'Retrieval exceeds the remaining chatbot daily budget.'],
    ['knowledge_both_budgets_exhausted', 'Retrieval exceeds both remaining daily budgets.'],
    ['knowledge_embedding_rate_exhausted', 'The chatbot reached its limit of 12 embedding requests per minute.'],
    ['chat_test_rate_limit', 'The chatbot reached its request limit for this minute.'],
    ['chat_test_conversation_limit', 'This conversation reached its message limit. Start a new test conversation.'],
    ['chat_test_thread_limit', 'You reached the limit of 20 open test conversations for this chatbot. Close a test to continue.'],
    ['chat_test_budget_exhausted', 'The chatbot or project daily budget was exceeded.'],
    ['chat_test_rate_or_size', 'The chatbot reached its request or conversation limit.'],
]);
const rateDetails = z.object({ limit: z.number().int().min(1).max(10), windowResetAt: z.iso.datetime() });

export function chatQuotaError(reason?: string, detail?: string) {
    const message = (reason && quotaMessages.get(reason)) || 'Chat budget, rate, or conversation limit reached';
    let raw: unknown;
    try { if (detail && detail.length <= 4096) raw = JSON.parse(detail); }
    catch { /* PostgREST may return plain-text details. */ }
    const quota = aiQuotaSnapshot.safeParse(raw);
    const rate = reason === 'chat_test_rate_limit' ? rateDetails.safeParse(raw) : undefined;
    return new HttpError(429, message, quota.success ? { quota: quota.data } : rate?.success ? { rate: rate.data } : undefined);
}
