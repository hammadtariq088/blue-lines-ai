import { z } from 'zod';

export const DEFAULT_KNOWLEDGE_MIN_SIMILARITY = 0.72;
export const knowledgeSimilarity = z.number().min(0.3).max(1);
export const privateChatMessage = z.object({ message: z.string().trim().min(1).max(2000) }).strict();
export const widgetChatMessage = privateChatMessage.extend({ requestId: z.uuid().optional() });

const count = z.number().int().nonnegative();
const matches = count.max(3);
const similarityScore = z.number().min(-1).max(1);
export type SourceCitation = { id: number; title: string; url: string | null; documentId?: string; documentReference?: number };

export function safeKnowledgeUrl(raw: string | null) {
    if (!raw || raw.length > 2048) return null;
    try {
        const url = new URL(raw);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    } catch { return null; }
}

export const retrievalReport = z.object({
    eligibleDocumentCount: count,
    eligibleChunkCount: count,
    highestSimilarity: similarityScore.nullable(),
    threshold: knowledgeSimilarity,
    matchedPassageCount: matches,
    strategy: z.literal('hybrid').optional(),
    keywordOnlyPassageCount: matches.optional(),
    contextUsed: z.boolean().optional(),
    reason: z.enum([
        'no_sources', 'excluded_by_draft', 'source_not_ready', 'website_url_changed', 'no_indexed_documents',
        'embedding_model_mismatch', 'no_eligible_chunks', 'awaiting_query', 'below_threshold', 'matched',
    ]),
    comparison: z.array(z.object({ threshold: knowledgeSimilarity, matchedPassageCount: matches })).max(5),
    candidates: z.array(z.object({
        title: z.string().max(180), score: similarityScore,
        keywordScore: z.number().min(0).max(1).optional(),
        combinedScore: z.number().min(0).max(1).optional(),
        admission: z.enum(['semantic', 'keyword', 'both', 'rejected']).optional(),
    })).max(3),
});

export const retrievalStatus = z.object({
    report: retrievalReport,
    embeddingModel: z.string().min(1).max(120),
    vectorDimensions: count,
    selectionMode: z.enum(['draft', 'legacy']),
    sources: z.array(z.object({
        id: z.uuid(),
        title: z.string().max(180),
        type: z.string(),
        status: z.string(),
        selected: z.boolean(),
        currentWebsite: z.boolean(),
        indexedDocumentCount: count,
        indexedChunkCount: count,
        embeddingCount: count,
        embeddingModels: z.array(z.string().max(120)),
        eligibleChunkCount: count,
        indexedCharacters: count,
        suspectTextChunkCount: count,
    })),
});

export type RetrievalReport = z.infer<typeof retrievalReport>;
export type RetrievalStatus = z.infer<typeof retrievalStatus>;
