import { describe, expect, it } from 'vitest';
import { envSchema } from '../src/env.js';
import { runtimeFeatures } from '../src/production.js';
import { readKnowledgeCommandEnv } from '../src/knowledge/diagnostics.js';

const base = {
    NODE_ENV: 'production', PORT: '10000', SUPABASE_URL: 'https://db.example.invalid',
    SUPABASE_ANON_KEY: 'fixture-public-key-value', CORS_ORIGINS: 'https://dashboard.example.invalid',
};
const ai = {
    OPENAI_API_KEY: 'sk-fixture-not-a-real-token', OPENAI_CHAT_MODEL: 'chat-fixture',
    OPENAI_DAILY_TOKEN_BUDGET: '200000', OPENAI_MAX_OUTPUT_TOKENS: '512',
    OPENAI_INPUT_USD_PER_MILLION: '1', OPENAI_OUTPUT_USD_PER_MILLION: '2',
    OPENAI_EMBEDDING_MODEL: 'embedding-fixture', OPENAI_EMBEDDING_USD_PER_MILLION: '0.1',
    SUPABASE_PRODUCTION_RPC_KEY: 'fixture-production-rpc-key',
};

describe('production feature activation', () => {
    it('starts with paid features and feature routes disabled and rejects development flags', () => {
        expect(runtimeFeatures(envSchema.parse(base))).toEqual({
            builder: false, testChat: false, knowledge: false, ingestion: false,
            crawl: false, rag: false, widget: false, support: false, widgetSupport: false, rpcKey: undefined,
        });
        for (const name of ['INTERNAL_CHAT_ENABLED', 'KNOWLEDGE_ENABLED', 'KNOWLEDGE_INGESTION_ENABLED',
            'KNOWLEDGE_RAG_ENABLED', 'KNOWLEDGE_CRAWL_ENABLED', 'WIDGET_DEV_ENABLED', 'WIDGET_DEV_LIVE']) {
            expect(envSchema.safeParse({ ...base, [name]: 'true' }).success, name).toBe(false);
        }
    });

    it('allows authenticated management and independent ingestion without the chat runtime', () => {
        const management = { ...base, PRODUCTION_CHATBOT_MANAGEMENT_ENABLED: 'true', PRODUCTION_KNOWLEDGE_ENABLED: 'true' };
        expect(envSchema.safeParse(management).success).toBe(true);
        expect(envSchema.safeParse({ ...management, NODE_ENV: 'development' }).success).toBe(false);

        const worker = { ...management, ...ai, OPENAI_CHAT_MODEL: undefined, PRODUCTION_INGESTION_ENABLED: 'true' };
        expect(runtimeFeatures(readKnowledgeCommandEnv(worker, false, true)).testChat).toBe(false);
        expect(() => readKnowledgeCommandEnv(worker, false)).toThrow();
        expect(() => readKnowledgeCommandEnv(management, false, true)).toThrow();
        expect(envSchema.safeParse({ ...worker, PRODUCTION_CRAWL_ENABLED: 'true' }).success).toBe(false);
        expect(envSchema.safeParse({ ...worker, PRODUCTION_CRAWL_ENABLED: 'true', KNOWLEDGE_CRAWL_CONTACT: 'ops@example.invalid' }).success).toBe(true);
    });

    it('requires context, budget, signing key and exact HTTPS widget origins', () => {
        const runtime = { ...base, ...ai, PRODUCTION_WIDGET_ENABLED: 'true', PRODUCTION_HYBRID_RAG_ENABLED: 'true',
            PRODUCTION_KNOWLEDGE_ENABLED: 'true', PRODUCTION_WIDGET_SIGNING_KEY: 'a1'.repeat(32) };
        for (const origin of [undefined, 'http://site.example.invalid', 'https://site.example.invalid:444',
            'https://*.example.invalid', 'https://site.example.invalid/']) {
            expect(envSchema.safeParse({ ...runtime, PRODUCTION_WIDGET_ORIGINS: origin }).success, origin).toBe(false);
        }
        const settings = { ...runtime, PRODUCTION_WIDGET_ORIGINS: 'https://site.example.invalid' };
        expect(envSchema.safeParse({ ...settings, PRODUCTION_HYBRID_RAG_ENABLED: 'false' }).success).toBe(false);
        expect(envSchema.safeParse({ ...settings, SUPABASE_PRODUCTION_RPC_KEY: base.SUPABASE_ANON_KEY }).success).toBe(false);
        expect(runtimeFeatures(envSchema.parse(settings)).widget).toBe(true);
    });
});
