import { KnowledgeDiagnostic } from '../knowledge/diagnostics.js';
import OpenAI from 'openai';
import { z } from 'zod';
import type { Env } from '../env.js';

export type InputMessage = { role: 'user' | 'assistant'; content: string };
export type Usage = { input_tokens: number; output_tokens: number };
export type ChatRequest = { instructions: string; input: InputMessage[]; maxOutput: number };
export type ChatEvent = { type: 'delta'; text: string } | { type: 'done'; usage: Usage; limited: boolean } | { type: 'failed'; usage: Usage };
export type ChatProvider = (request: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>;

type SDK = { responses: { create(body: {
    model: string; instructions: string; input: InputMessage[]; max_output_tokens: number;
    stream: true; store: false; tools: [];
}, options: { signal: AbortSignal; maxRetries: number }): Promise<AsyncIterable<unknown>> } };

const usageSchema = z.object({
    input_tokens: z.number().int().positive(), output_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().positive().optional(),
}).refine(u => u.total_tokens === undefined || u.total_tokens === u.input_tokens + u.output_tokens);
const responseEvent = z.object({
    type: z.string(),
    delta: z.string().optional(),
    response: z.object({
        usage: usageSchema.nullable().optional(),
        incomplete_details: z.object({ reason: z.string() }).nullable().optional(),
    }).optional(),
});

export function openAIProvider(client: SDK, model: string): ChatProvider {
    return async function* ({ instructions, input, maxOutput }, signal) {
        const stream = await client.responses.create({
            model, instructions, input, max_output_tokens: maxOutput, stream: true, store: false, tools: [],
        }, { signal, maxRetries: 0 });
        for await (const raw of stream) {
            const event = responseEvent.parse(raw);
            if ((event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') && event.delta) {
                yield { type: 'delta', text: event.delta };
            }
            if (event.type === 'response.completed' || event.type === 'response.incomplete') {
                const limited = event.type === 'response.incomplete';
                if (!event.response?.usage) break;
                if (limited && event.response.incomplete_details?.reason !== 'max_output_tokens') {
                    yield { type: 'failed', usage: event.response.usage };
                    return;
                }
                yield { type: 'done', usage: event.response.usage, limited };
                return;
            }
            if (event.type === 'response.failed' && event.response?.usage) {
                yield { type: 'failed', usage: event.response.usage };
                return;
            }
            if (event.type === 'error' || event.type === 'response.failed') break;
        }
        throw new Error('Model stream did not complete');
    };
}

export function createOpenAIClient(env: Env) {
    if (!env.OPENAI_API_KEY) throw new Error('Private OpenAI provider is not configured');
    return new OpenAI({
        apiKey: env.OPENAI_API_KEY, timeout: 10_000, maxRetries: 0, baseURL: 'https://api.openai.com/v1', logLevel: 'off',
    });
}

export function createOpenAIProvider(env: Env, client = createOpenAIClient(env)): ChatProvider {
    if (!env.OPENAI_CHAT_MODEL) throw new Error('Private chat model is not configured');
    return openAIProvider(client, env.OPENAI_CHAT_MODEL);
}

export const EMBEDDING_DIMENSIONS = 1536;
export type EmbedProvider = (input: string[], signal: AbortSignal, onUsage?: (tokens: number) => void) => Promise<{ vectors: number[][]; tokens: number }>;

export function embeddingProvider(client: Pick<OpenAI, 'embeddings'>, model: string, { maxRetries = 0 }: { maxRetries?: 0 } = {}): EmbedProvider {
    return async (input, signal, onUsage) => {
        const response = await client.embeddings.create({
            model, input, dimensions: EMBEDDING_DIMENSIONS, encoding_format: 'float',
        }, { signal, maxRetries });
        const tokens = response.usage?.prompt_tokens;
        if (!Number.isSafeInteger(tokens) || tokens <= 0 ||
            (response.usage.total_tokens !== undefined && response.usage.total_tokens !== tokens)) {
            throw new KnowledgeDiagnostic('embed', 'EMBEDDING_RESPONSE');
        }
        onUsage?.(tokens);
        const rows = [...response.data].sort((a, b) => a.index - b.index);
        if (rows.some(row => Array.isArray(row.embedding) && row.embedding.length !== EMBEDDING_DIMENSIONS)) {
            throw new KnowledgeDiagnostic('embed', 'EMBEDDING_DIMENSIONS');
        }
        if (rows.length !== input.length || rows.some((row, i) => row.index !== i || !Array.isArray(row.embedding) ||
            row.embedding.some(value => !Number.isFinite(value)) || !row.embedding.some(value => value !== 0))) {
            throw new KnowledgeDiagnostic('embed', 'EMBEDDING_RESPONSE');
        }
        return { vectors: rows.map(row => row.embedding), tokens };
    };
}
