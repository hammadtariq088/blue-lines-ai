import { z } from 'zod';
import type { Env } from '../env.js';

export type InputMessage = { role: 'user' | 'assistant'; content: string };
export type Usage = { input_tokens: number; output_tokens: number };
export type ChatRequest = { instructions: string; input: InputMessage[]; maxOutput: number };
export type ChatEvent = { type: 'delta'; text: string } | { type: 'done'; usage: Usage; limited: boolean };
export type ChatProvider = (request: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>;

type SDK = { responses: { create(body: {
    model: string; instructions: string; input: InputMessage[]; max_output_tokens: number;
    stream: true; store: false; tools: [];
}, options: { signal: AbortSignal; maxRetries: number }): Promise<AsyncIterable<unknown>> } };
type SDKConstructor = new (config: { apiKey: string; timeout: number; maxRetries: number; baseURL: string; logLevel: 'off' }) => SDK;

const usageSchema = z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() });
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
        }, { signal, maxRetries: 1 });
        for await (const raw of stream) {
            const event = responseEvent.parse(raw);
            if ((event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') && event.delta) {
                yield { type: 'delta', text: event.delta };
            }
            if (event.type === 'response.completed' || event.type === 'response.incomplete') {
                const limited = event.type === 'response.incomplete';
                if (!event.response?.usage || (limited && event.response.incomplete_details?.reason !== 'max_output_tokens')) break;
                yield { type: 'done', usage: event.response.usage, limited };
                return;
            }
            if (event.type === 'error' || event.type === 'response.failed') break;
        }
        throw new Error('Model stream did not complete');
    };
}

export async function createOpenAIProvider(env: Env): Promise<ChatProvider> {
    if (!env.OPENAI_API_KEY || !env.OPENAI_CHAT_MODEL) throw new Error('Private chat provider is not configured');
    // Keep the SDK outside compilation and load it only when the private engine is enabled.
    const packageName = 'openai';
    const { default: OpenAI } = await import(packageName) as { default: SDKConstructor };
    return openAIProvider(new OpenAI({
        apiKey: env.OPENAI_API_KEY, timeout: 10_000, maxRetries: 0, baseURL: 'https://api.openai.com/v1', logLevel: 'off',
    }), env.OPENAI_CHAT_MODEL);
}
