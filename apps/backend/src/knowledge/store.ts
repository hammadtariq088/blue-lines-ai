import { AsyncLocalStorage } from 'node:async_hooks';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { reportQuotaCheckViolation } from '../chat/constraint-diagnostics.js';
import { EMBEDDING_DIMENSIONS, type EmbedProvider } from '../chat/openai.js';
import { runtimeFeatures } from '../production.js';
import type { Env } from '../env.js';
import { HttpError } from '../http-error.js';
import { diagnose, KnowledgeDiagnostic, KnowledgeRpcFailure } from './diagnostics.js';
import { MAX_FILE_BYTES } from './content.js';

const bucket = 'knowledge-documents';
const storagePath = z.string().regex(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(?:pdf|txt)$/i);
export type KnowledgeScope = { tenant: string; site: string; actor: string };
export type EmbedScope = KnowledgeScope & { bot: string; thread?: string; job?: string; run?: string; turn?: string; batch?: number };

export function knowledgeRpcError(code: string) {
    switch (code) {
        case '42501': return new HttpError(403, 'Knowledge access denied');
        case 'P0002': return new HttpError(404, 'Knowledge item unavailable');
        case '55P03': return new HttpError(409, 'The job is already queued, running, or cancelled');
        case '55000': return new HttpError(409, 'Automatic knowledge queueing or website crawling is disabled in Supabase. Contact the deployment operator.');
        case '54000': return new HttpError(429, 'Knowledge or token budget limit reached');
        case '22023': return new HttpError(400, 'Invalid knowledge source or chatbot configuration');
        default: return new HttpError(503, 'Knowledge data is unavailable');
    }
}

export function createKnowledgeStore(env: Env) {
    const { knowledge, rpcKey } = runtimeFeatures(env);
    if (!knowledge || !rpcKey) {
        throw new Error('Private knowledge base is disabled');
    }
    const rpcResponse = new AsyncLocalStorage<{ status?: number }>();
    const db = createClient(env.SUPABASE_URL, rpcKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (url, init) => {
            const timeout = AbortSignal.timeout(15_000);
            const signal = init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
            return fetch(url, { ...init, signal }).then(response => {
                const context = rpcResponse.getStore();
                if (context) context.status = response.status;
                return response;
            }, error => {
                if (signal.aborted) throw signal.reason;
                throw error;
            });
        } },
    });
    const rpc = async (name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> => {
        const info: { status?: number } = {};
        return rpcResponse.run(info, async () => {
            try {
                const query = db.rpc(name, args).throwOnError();
                const { data } = await (signal ? query.abortSignal(signal) : query);
                return data;
            } catch (error) {
                reportQuotaCheckViolation(name, error);
                const raw = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined;
                const response = knowledgeRpcError(typeof raw === 'string' ? raw : '');
                throw new KnowledgeRpcFailure(response.status, response.message, error, info.status);
            }
        });
    };
    return {
        rpc,
        async verifyDimensions() {
            if (await rpc('knowledge_dimensions') !== EMBEDDING_DIMENSIONS) {
                throw new KnowledgeDiagnostic('database-dimensions', 'DATABASE_DIMENSIONS');
            }
        },
        async upload(path: string, data: Buffer, contentType: string) {
            const { error } = await db.storage.from(bucket).upload(storagePath.parse(path), data, { contentType, upsert: false });
            if (error) throw new HttpError(503, 'Private file upload failed');
        },
        async download(path: string, signal: AbortSignal) {
            const { data, error } = await db.storage.from(bucket).download(storagePath.parse(path)).asStream();
            if (error || !data) throw new Error('Private attachment is unavailable');
            const reader = data.getReader();
            const chunks: Uint8Array[] = [];
            let length = 0;
            const cancel = () => { void reader.cancel().catch(() => {}); };
            signal.addEventListener('abort', cancel, { once: true });
            try {
                for (;;) {
                    signal.throwIfAborted();
                    const part = await reader.read();
                    signal.throwIfAborted();
                    if (part.done) break;
                    length += part.value.byteLength;
                    if (length > MAX_FILE_BYTES) throw new Error('Private attachment exceeds size limit');
                    chunks.push(part.value);
                }
                return Buffer.concat(chunks, length);
            } finally {
                signal.removeEventListener('abort', cancel);
                await reader.cancel().catch(() => {});
            }
        },
        async cleanup(path: string) {
            const { error } = await db.storage.from(bucket).remove([storagePath.parse(path)]);
            if (error) throw new Error('Private attachment cleanup could not finish');
            await rpc('knowledge_cleanup', { operation: 'ack', item: path });
        },
    };
}

export type KnowledgeStore = ReturnType<typeof createKnowledgeStore>;

export function meteredEmbeddings(
    store: Pick<KnowledgeStore, 'rpc'>, provider: EmbedProvider,
    options: { model: string; usdPerMillion: number; report?: (error: KnowledgeDiagnostic) => void },
) {
    function reserve(scope: EmbedScope, amount: number, mode: 'embedding' | 'context', signal: AbortSignal) {
        if (mode === 'context' && scope.thread && scope.turn) {
            return store.rpc('chat_test_reserve_context', {
                tenant: scope.tenant, site: scope.site, actor: scope.actor, bot: scope.bot, thread: scope.thread,
                turn: scope.turn, project_limit: null, amount,
            }, signal).catch(error => { throw diagnose('quota', error, amount); });
        }
        if (scope.job && scope.run && scope.batch !== undefined) {
            return store.rpc('knowledge_reserve_batch', {
                tenant: scope.tenant, site: scope.site, actor: scope.actor, bot: scope.bot,
                job: scope.job, run: scope.run, batch: scope.batch, amount, project_limit: null,
            }, signal).catch(error => { throw diagnose('quota', error, amount); });
        }
        return store.rpc('knowledge_reserve', {
            tenant: scope.tenant, site: scope.site, actor: scope.actor, bot: scope.bot, thread: scope.thread ?? null,
            job: scope.job ?? null, run: scope.run ?? null, project_limit: null, amount, mode,
        }, signal).catch(error => { throw diagnose('quota', error, amount); });
    }
    return {
        async embed(scope: EmbedScope, inputs: string[], signal: AbortSignal) {
            const bytes = inputs.reduce((sum, item) => sum + Buffer.byteLength(item), 0);
            if (!inputs.length || inputs.length > 8 || bytes > 48_000) throw new Error('Invalid embedding batch');
            const hold = await reserve(scope, bytes + 32 * inputs.length, 'embedding', signal);
            const parsed = z.uuid().safeParse(hold);
            if (!parsed.success) throw new KnowledgeDiagnostic('quota', 'QUOTA_RESPONSE_INVALID');
            const mark = parsed.data;
            let usage: Record<string, unknown> = { model: options.model };
            const record = (tokens: number) => {
                usage = { ...usage, inputTokens: tokens, singleAttempt: true,
                    estimatedUsd: tokens * options.usdPerMillion / 1_000_000 };
            };
            try {
                if (signal.aborted) record(0);
                signal.throwIfAborted();
                const embedded = await provider(inputs, signal, record);
                record(embedded.tokens);
                return embedded.vectors;
            } finally {
                // Missing terminal data never refunds a reservation.
                const settle = () => store.rpc('knowledge_embed_finish', { tenant: scope.tenant, bot: scope.bot, mark, usage });
                await settle().catch(settle).catch(error => {
                    const diagnostic = diagnose('usage-finalize', error);
                    options.report?.(diagnostic);
                    if (usage.singleAttempt === true) throw diagnostic;
                });
            }
        },
        async context(scope: EmbedScope, instructions: string, signal: AbortSignal) {
            await reserve(scope, (scope.turn ? 1 : 2) * (Buffer.byteLength(instructions) + 256), 'context', signal);
        },
    };
}
