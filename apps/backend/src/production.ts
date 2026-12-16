import { z } from 'zod';
import type { Env } from './env.js';
import { widgetOrigin } from './widget/config.js';

const flag = z.enum(['true', 'false']).optional();
export const productionEnv = z.object({
    PRODUCTION_CHATBOT_MANAGEMENT_ENABLED: flag,
    PRODUCTION_CHAT_TESTING_ENABLED: flag,
    PRODUCTION_KNOWLEDGE_ENABLED: flag,
    PRODUCTION_INGESTION_ENABLED: flag,
    PRODUCTION_CRAWL_ENABLED: flag,
    PRODUCTION_HYBRID_RAG_ENABLED: flag,
    PRODUCTION_WIDGET_ENABLED: flag,
    SUPPORT_WORKSPACE_ENABLED: flag,
    PRODUCTION_WIDGET_SUPPORT_ENABLED: flag,
    PRODUCTION_WIDGET_ORIGINS: z.string().transform(value => value.split(',').map(item => item.trim()))
        .refine(origins => origins.length <= 100 && origins.every(origin => {
            const url = widgetOrigin(origin);
            return url?.protocol === 'https:' && url.port === '' && origin.length <= 360;
        }), 'Use exact HTTPS origins on port 443').optional(),
    PRODUCTION_WIDGET_SIGNING_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
    SUPABASE_PRODUCTION_RPC_KEY: z.string().trim().min(20).optional(),
    RENDER_TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),
});

export function checkProductionEnv(env: Env, ctx: z.RefinementCtx) {
    const issue = (key: keyof Env, message: string) => ctx.addIssue({ code: 'custom', path: [key], message });
    for (const flag of [
        'PRODUCTION_CHATBOT_MANAGEMENT_ENABLED', 'PRODUCTION_CHAT_TESTING_ENABLED', 'PRODUCTION_KNOWLEDGE_ENABLED',
        'PRODUCTION_INGESTION_ENABLED', 'PRODUCTION_CRAWL_ENABLED', 'PRODUCTION_HYBRID_RAG_ENABLED', 'PRODUCTION_WIDGET_ENABLED', 'PRODUCTION_WIDGET_SUPPORT_ENABLED',
    ] as const) {
        if (env[flag] === 'true' && env.NODE_ENV !== 'production') issue(flag, 'Requires production mode');
    }
    if (env.NODE_ENV !== 'production') return;
    for (const key of ['SUPABASE_URL', 'CORS_ORIGINS'] as const) {
        const urls = key === 'CORS_ORIGINS' ? env.CORS_ORIGINS : [env.SUPABASE_URL];
        if (urls.some(url => !url.startsWith('https://'))) issue(key, 'Requires HTTPS in production');
    }

    const features = runtimeFeatures(env);
    const chat = features.testChat || features.widget;
    const embeddings = features.rag;
    const require = (keys: readonly (keyof Env)[]) => {
        for (const key of keys) if (env[key] === undefined) issue(key, 'Required by enabled production features');
    };
    if (chat || embeddings) require(['OPENAI_API_KEY', 'OPENAI_DAILY_TOKEN_BUDGET', 'SUPABASE_PRODUCTION_RPC_KEY']);
    if (chat) require(['OPENAI_CHAT_MODEL', 'OPENAI_MAX_OUTPUT_TOKENS', 'OPENAI_INPUT_USD_PER_MILLION', 'OPENAI_OUTPUT_USD_PER_MILLION']);
    if (embeddings) require(['OPENAI_EMBEDDING_MODEL', 'OPENAI_EMBEDDING_USD_PER_MILLION']);
    if (features.testChat && !features.builder) issue('PRODUCTION_CHAT_TESTING_ENABLED', 'Requires chatbot management');
    if (features.ingestion && !features.knowledge) issue('PRODUCTION_INGESTION_ENABLED', 'Requires knowledge management');
    if (features.rag && (!features.knowledge || !chat)) issue('PRODUCTION_HYBRID_RAG_ENABLED', 'Requires knowledge management and a chat runtime');
    if (features.crawl) {
        if (!features.ingestion) issue('PRODUCTION_CRAWL_ENABLED', 'Requires ingestion');
        require(['KNOWLEDGE_CRAWL_CONTACT']);
    }
    if (features.widgetSupport && (!features.widget || !features.support)) {
        issue('PRODUCTION_WIDGET_SUPPORT_ENABLED', 'Requires the production widget and support workspace');
    }
    if (features.widget) {
        if (!features.rag) issue('PRODUCTION_WIDGET_ENABLED', 'Requires hybrid retrieval for published knowledge');
        require(['PRODUCTION_WIDGET_ORIGINS', 'PRODUCTION_WIDGET_SIGNING_KEY']);
    }
    if (env.SUPABASE_PRODUCTION_RPC_KEY && [env.SUPABASE_ANON_KEY, env.SUPABASE_CHAT_RPC_SERVICE_KEY].includes(env.SUPABASE_PRODUCTION_RPC_KEY)) {
        issue('SUPABASE_PRODUCTION_RPC_KEY', 'Use a separate server-only credential for the production project');
    }
    if (env.PRODUCTION_WIDGET_SIGNING_KEY && env.PRODUCTION_WIDGET_SIGNING_KEY === env.WIDGET_SESSION_SIGNING_KEY) {
        issue('PRODUCTION_WIDGET_SIGNING_KEY', 'Use a separate production signing key');
    }
}

export function runtimeFeatures(env: Env) {
    if (env.NODE_ENV === 'production') {
        return {
            builder: env.PRODUCTION_CHATBOT_MANAGEMENT_ENABLED === 'true',
            testChat: env.PRODUCTION_CHAT_TESTING_ENABLED === 'true',
            knowledge: env.PRODUCTION_KNOWLEDGE_ENABLED === 'true',
            ingestion: env.PRODUCTION_INGESTION_ENABLED === 'true',
            crawl: env.PRODUCTION_CRAWL_ENABLED === 'true',
            rag: env.PRODUCTION_HYBRID_RAG_ENABLED === 'true',
            widget: env.PRODUCTION_WIDGET_ENABLED === 'true',
            support: env.SUPPORT_WORKSPACE_ENABLED === 'true',
            widgetSupport: env.PRODUCTION_WIDGET_SUPPORT_ENABLED === 'true',
            rpcKey: env.SUPABASE_PRODUCTION_RPC_KEY,
        };
    }
    const dev = env.NODE_ENV === 'development';
    return {
        builder: true,
        testChat: dev && env.INTERNAL_CHAT_ENABLED === 'true' && env.OPENAI_LIVE_TEST_APPROVED === 'true',
        knowledge: dev && env.KNOWLEDGE_ENABLED === 'true',
        ingestion: dev && env.KNOWLEDGE_INGESTION_ENABLED === 'true',
        crawl: dev && env.KNOWLEDGE_CRAWL_ENABLED === 'true',
        rag: dev && env.KNOWLEDGE_RAG_ENABLED === 'true',
        widget: dev && env.WIDGET_DEV_ENABLED === 'true',
        support: env.SUPPORT_WORKSPACE_ENABLED === 'true',
        widgetSupport: false,
        rpcKey: dev ? env.SUPABASE_CHAT_RPC_SERVICE_KEY : undefined,
    };
}
