import OpenAI from 'openai';
import { z } from 'zod';
import { HttpError } from '../http-error.js';
import { KnowledgeDiagnostic } from '../knowledge/diagnostics.js';

export type ChatStage = 'reservation' | 'support-guard' | 'catalog' | 'retrieval' | 'preflight' | 'embedding'
    | 'search' | 'context' | 'provider' | 'stream' | 'settlement' | 'recovery';

export function reportChatFailure(requestId: string, stage: ChatStage, error: unknown, timeout = false) {
    const quota = error instanceof KnowledgeDiagnostic ? error.quotaError : error instanceof HttpError ? error : undefined;
    const status = error instanceof OpenAI.APIError ? error.status : quota?.status;
    const details = quota?.status === 429 || quota?.details?.code === 'ai_policy_missing' ? quota.details : undefined;
    const code = timeout ? 'timeout'
        : error instanceof KnowledgeDiagnostic ? error.code
        : error instanceof z.ZodError ? 'invalid_response'
        : error instanceof OpenAI.APIError ? 'provider_error'
        : error instanceof HttpError ? 'rpc_error' : 'failed';
    // Never serialize the exception, an upstream body, or a provider request.
    console.error('Chat request failed', { requestId, stage, code, status, quotaCode: details?.code });
    return { requestId, stage, code, details };
}
