import { z } from 'zod';

const flag = z.enum(['true', 'false']).optional();
const model = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/);
const positiveInt = (max: number) => z.coerce.number().int().min(1).max(max);
export const chatEnv = z.object({
    INTERNAL_CHAT_ENABLED: flag,
    OPENAI_LIVE_TEST_APPROVED: flag,
    OPENAI_API_KEY: z.string().trim().regex(/^sk-[a-zA-Z0-9_-]{16,}$/).optional(),
    OPENAI_CHAT_MODEL: model.optional(),
    OPENAI_EMBEDDING_MODEL: model.optional(),
    OPENAI_MAX_OUTPUT_TOKENS: positiveInt(2048).optional(),
    OPENAI_DAILY_TOKEN_BUDGET: positiveInt(10_000_000).optional(),
    OPENAI_INPUT_USD_PER_MILLION: z.coerce.number().positive().max(100000).optional(),
    OPENAI_OUTPUT_USD_PER_MILLION: z.coerce.number().positive().max(100000).optional(),
    SUPABASE_CHAT_RPC_SERVICE_KEY: z.string().trim().min(20).optional(),
});

export function checkChatEnv(env: z.infer<typeof chatEnv> & { NODE_ENV: string }, ctx: z.RefinementCtx) {
    if (env.INTERNAL_CHAT_ENABLED !== 'true') return;
    if (env.NODE_ENV !== 'development' || env.OPENAI_LIVE_TEST_APPROVED !== 'true') {
        ctx.addIssue({ code: 'custom', path: ['INTERNAL_CHAT_ENABLED'], message: 'Requires development mode and explicit live-test approval' });
    }
    for (const key of [
        'OPENAI_API_KEY', 'OPENAI_CHAT_MODEL', 'OPENAI_EMBEDDING_MODEL', 'OPENAI_MAX_OUTPUT_TOKENS',
        'OPENAI_DAILY_TOKEN_BUDGET', 'OPENAI_INPUT_USD_PER_MILLION', 'OPENAI_OUTPUT_USD_PER_MILLION', 'SUPABASE_CHAT_RPC_SERVICE_KEY',
    ] as const) {
        if (env[key] === undefined) ctx.addIssue({ code: 'custom', path: [key], message: 'Required for private chat tests' });
    }
}
