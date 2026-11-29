import { z } from 'zod';

export const knowledgeEnv = z.object({
    KNOWLEDGE_ENABLED: z.enum(['true', 'false']).optional(),
    KNOWLEDGE_INGESTION_ENABLED: z.enum(['true', 'false']).optional(),
    KNOWLEDGE_RAG_ENABLED: z.enum(['true', 'false']).optional(),
    KNOWLEDGE_CRAWL_ENABLED: z.enum(['true', 'false']).optional(),
    KNOWLEDGE_CRAWL_MAX_PAGES: z.coerce.number().int().min(1).max(12).default(4).optional(),
    KNOWLEDGE_CHUNK_SIZE: z.coerce.number().int().min(300).max(1400).optional(),
    KNOWLEDGE_CHUNK_OVERLAP: z.coerce.number().int().min(0).max(250).optional(),
    KNOWLEDGE_MIN_SIMILARITY: z.coerce.number().min(0.3).max(1).optional(),
    OPENAI_EMBEDDING_USD_PER_MILLION: z.coerce.number().positive().max(100000).optional(),
    KNOWLEDGE_CRAWL_CONTACT: z.email().optional(),
    KNOWLEDGE_PDFTOTEXT: z.string().regex(/^\/[a-zA-Z0-9_./-]+$/).optional(),
});

export function checkKnowledgeEnv(
    env: z.infer<typeof knowledgeEnv> & { NODE_ENV: string; INTERNAL_CHAT_ENABLED?: string; SUPABASE_CHAT_RPC_SERVICE_KEY?: string },
    ctx: z.RefinementCtx,
) {
    const issue = (key: string, message: string) => ctx.addIssue({ code: 'custom', path: [key], message });
    if (env.KNOWLEDGE_ENABLED === 'true' && (env.NODE_ENV !== 'development' || !env.SUPABASE_CHAT_RPC_SERVICE_KEY)) {
        issue('KNOWLEDGE_ENABLED', 'Requires development mode and a development chat RPC key');
    }
    if (env.KNOWLEDGE_INGESTION_ENABLED === 'true' || env.KNOWLEDGE_RAG_ENABLED === 'true') {
        if (env.KNOWLEDGE_ENABLED !== 'true' || env.INTERNAL_CHAT_ENABLED !== 'true' || !env.OPENAI_EMBEDDING_USD_PER_MILLION) {
            issue('KNOWLEDGE_ENABLED', 'Ingestion and retrieval require private chat approval, knowledge enabled, and a configured embedding rate');
        }
    }
    if (env.KNOWLEDGE_CRAWL_ENABLED === 'true' && (env.KNOWLEDGE_INGESTION_ENABLED !== 'true' || !env.KNOWLEDGE_CRAWL_CONTACT)) {
        issue('KNOWLEDGE_CRAWL_ENABLED', 'Crawling requires explicit ingestion enablement and a contact email');
    }
    if ((env.KNOWLEDGE_CHUNK_OVERLAP ?? 120) >= (env.KNOWLEDGE_CHUNK_SIZE ?? 1000)) {
        issue('KNOWLEDGE_CHUNK_OVERLAP', 'Must be smaller than chunk size');
    }
}
