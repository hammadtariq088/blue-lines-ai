import { z } from 'zod';

export const knowledgeQueueSchema = z.strictObject({ permission: z.literal(true).optional() });
export const knowledgeCancelSchema = z.strictObject({ jobId: z.uuid().optional() });

export type KnowledgeJobStatus = {
    state: 'pending' | 'processing' | 'ready' | 'failed' | 'cancelled';
    stage: 'crawling' | 'extracting' | 'chunking' | 'embedding' | 'indexing' | null;
    attempts: number;
    automatic: boolean;
    queued_at: string;
    started_at: string | null;
    finished_at: string | null;
    heartbeat_at: string | null;
    next_attempt_at: string | null;
    pages_extracted: number;
    chunks_planned: number;
    chunks_embedded: number;
};
