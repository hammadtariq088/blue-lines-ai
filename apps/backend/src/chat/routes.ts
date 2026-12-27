import { aiQuotaSnapshot, DEFAULT_KNOWLEDGE_MIN_SIMILARITY, language, personality, privateChatMessage, privateChatSettings, retrievalStatus } from '@blue-lines/shared';
import { once } from 'node:events';
import type { Express, Response } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { runtimeFeatures } from '../production.js';
import type { Env } from '../env.js';
import { HttpError } from '../http-error.js';
import type { Retrieve } from '../knowledge/retrieve.js';
import { reportChatFailure, type ChatStage } from './diagnostics.js';
import type { ChatProvider } from './openai.js';
import { conversationalReply, noKnowledgeReply } from './conversation.js';
import { reportQuotaCheckViolation } from './constraint-diagnostics.js';
import { chatQuotaError } from './quota.js';
import { buildInstructions, estimateUsage, privateOutputGuard, privatePolicy, streamReply, unusedChatUsage } from './service.js';

const root = '/api/organizations/:organizationId/websites/:websiteId/internal-chat';
const bots = root + '/chatbots';
const threads = bots + '/:botId/conversations';
const uuid = z.uuid();
const configuration = z.object({
    name: z.string().trim().min(2).max(120),
    instructions: z.string().trim().max(3000),
    contact: z.string().trim().max(240),
    ...privateChatSettings.pick({ dailyTokens: true, requestsPerMinute: true }).shape,
}).strict();
export const reservationSchema = z.object({
    turn: uuid, business: z.string(),
    settings: configuration.omit({ name: true }).extend({
        ...privateChatSettings.pick({ knowledgeDailyTokens: true, catalogDailyTokens: true, monthlyUsd: true }).shape,
        language: language.optional(), personality: personality.optional(),
        supportMessage: z.string().max(320).optional(),
    }),
    history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(10),
});

type Scope = { tenant: string; site: string; actor: string };
type Caller = { db: SupabaseClient; userId: string; role?: string };
type ChatOptions = { production?: boolean; timeoutMs?: number; maxOutput: number; model: string; inputRate: number; outputRate: number;
    knowledge?: { model: string; threshold: number } };
type Rpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;

function checkDb(error: { code?: string } | null) {
    if (error) throw new HttpError(503, 'Internal chat data is unavailable');
}

export function mapChatRpcError(code: string, reason?: string, details?: string) {
    if (code === '54000') return chatQuotaError(reason, details);
    if (code === '55P03') return new HttpError(409, 'A reply is already in progress');
    if (code === '42501') return new HttpError(403, 'Internal chat access denied');
    if (code === 'P0002') return new HttpError(404, 'Chatbot or conversation is unavailable');
    if (code === '22023') return new HttpError(400, 'Invalid chat settings');
    return new HttpError(503, 'Internal chat data is unavailable');
}

export function registerInternalChat(app: Express, provider: ChatProvider, options: ChatOptions, rpc: Rpc, retrieve?: Retrieve) {
    const caller = (res: Response) => res.locals.context as Caller;
    const scope = (res: Response) => res.locals.chatScope as Scope;
    app.use(root, async (req, res, next) => {
        const tenant = uuid.parse(req.params.organizationId);
        const site = uuid.parse(req.params.websiteId);
        const { db, userId, role } = caller(res);
        if (role !== 'organization_owner' && role !== 'organization_admin') {
            throw new HttpError(403, 'Organization administrator access required');
        }
        const { data, error } = await db.from('websites').select('id').eq('organization_id', tenant).eq('id', site).maybeSingle();
        checkDb(error);
        if (!data) throw new HttpError(404, 'Website not found');
        res.locals.chatScope = { tenant, site, actor: userId };
        next();
    });

    async function botScope(res: Response, botId: unknown) {
        const bot = uuid.parse(botId);
        const s = scope(res);
        const { data, error } = await caller(res).db.from('chatbots').select('id')
            .eq('organization_id', s.tenant).eq('website_id', s.site).eq('id', bot).maybeSingle();
        checkDb(error);
        if (!data) throw new HttpError(404, 'Chatbot not found');
        return { ...s, bot };
    }

    app.get(bots, async (_req, res) => {
        const s = scope(res);
        const { data, error } = await caller(res).db.from('chatbots').select('id,name,status')
            .eq('organization_id', s.tenant).eq('website_id', s.site).order('created_at', { ascending: false }).limit(50);
        checkDb(error);
        res.json({ data });
    });
    if (!options.production) app.post(bots, async (req, res) => {
        const data = await rpc('chat_test_manage', { ...scope(res), operation: 'create_bot', bot: null, thread: null, payload: configuration.parse(req.body) });
        res.status(201).json({ data });
    });
    if (!options.production) app.patch(bots + '/:botId', async (req, res) => {
        const s = await botScope(res, req.params.botId);
        const data = await rpc('chat_test_manage', { ...s, operation: 'configure_bot', thread: null, payload: configuration.parse(req.body) });
        res.json({ data });
    });
    app.get(bots + '/:botId/usage', async (req, res) => {
        const s = await botScope(res, req.params.botId);
        const summary = aiQuotaSnapshot.safeParse(await rpc('chat_test_usage', { ...s, project_limit: null }));
        if (!summary.success) throw new HttpError(503, 'AI usage is temporarily unavailable');
        res.json({ data: summary.data });
    });
    app.get(bots + '/:botId/retrieval', async (req, res) => {
        const { tenant, site, bot } = await botScope(res, req.params.botId);
        if (!options.knowledge) {
            res.json({ data: { enabled: false, status: null } });
            return;
        }
        const { data, error } = await caller(res).db.rpc('knowledge_retrieval_status', {
            tenant, site, bot, embedding_model: options.knowledge.model, threshold: options.knowledge.threshold,
        });
        checkDb(error);
        const status = retrievalStatus.safeParse(data);
        if (!status.success) throw new HttpError(503, 'Retrieval diagnostics are temporarily unavailable');
        res.json({ data: { enabled: Boolean(retrieve), status: status.data } });
    });
    app.get(threads, async (req, res) => {
        const s = await botScope(res, req.params.botId);
        const { data, error } = await caller(res).db.from('conversations').select('id,status,created_at')
            .eq('organization_id', s.tenant).eq('chatbot_id', s.bot).eq('internal_user_id', s.actor)
            .order('created_at', { ascending: false }).limit(20);
        checkDb(error);
        res.json({ data });
    });
    async function manageConversation(res: Response, botId: unknown, operation: string, thread: string | null) {
        const s = await botScope(res, botId);
        if (!options.production) return rpc('chat_test_manage', { ...s, operation, thread, payload: {} });
        const { tenant, site, bot } = s;
        const { data, error } = await caller(res).db.rpc('manage_test_conversation', { tenant, site, bot, thread, operation });
        if (error) throw mapChatRpcError(error.code, error.message, error.details);
        return data;
    }

    app.post(threads, async (req, res) => {
        res.status(201).json({ data: await manageConversation(res, req.params.botId, 'create_thread', null) });
    });
    app.patch(threads + '/:threadId/close', async (req, res) => {
        res.json({ data: await manageConversation(res, req.params.botId, 'close_thread', uuid.parse(req.params.threadId)) });
    });
    app.get(threads + '/:threadId/messages', async (req, res) => {
        const s = await botScope(res, req.params.botId);
        const thread = uuid.parse(req.params.threadId);
        const { db } = caller(res);
        const { data: match, error: e } = await db.from('conversations').select('id')
            .eq('id', thread).eq('organization_id', s.tenant).eq('chatbot_id', s.bot).eq('internal_user_id', s.actor).maybeSingle();
        checkDb(e);
        if (!match) throw new HttpError(404, 'Conversation not found');
        const { data, error } = await db.from('messages').select('id,role,content,created_at,citations')
            .eq('organization_id', s.tenant).eq('conversation_id', thread).order('created_at').order('id').limit(80);
        checkDb(error);
        res.json({ data });
    });
    app.post(threads + '/:threadId/messages', async (req, res) => {
        const { message } = privateChatMessage.parse(req.body);
        const s = { ...await botScope(res, req.params.botId), thread: uuid.parse(req.params.threadId) };
        const disconnect = new AbortController();
        res.once('close', () => disconnect.abort());
        const raw = await rpc('chat_test_begin', {
            ...s, message, output_limit: options.maxOutput, project_limit: null, attempts: 1,
        }).catch(error => {
            reportChatFailure(res.locals.requestId, 'reservation', error);
            throw error;
        });
        const reservation = reservationSchema.safeParse(raw);
        if (!reservation.success) {
            reportChatFailure(res.locals.requestId, 'reservation', reservation.error);
            const known = reservationSchema.pick({ turn: true }).safeParse(raw);
            if (known.success) await rpc('chat_test_finish', {
                ...s, turn: known.data.turn, result: 'failed', answer: null, usage: unusedChatUsage(options.model),
            }).catch(() => {});
            throw new HttpError(503, 'Internal chat configuration is unavailable');
        }
        const { turn, business, history, settings } = reservation.data;
        const deadline = AbortSignal.timeout(options.timeoutMs ?? 30_000);
        const signal = AbortSignal.any([disconnect.signal, deadline]);
        const finish = (result: string, answer: string | null, usage: unknown) =>
            rpc('chat_test_finish', { ...s, turn, result, answer, usage });

        async function event(name: string, data: unknown) {
            signal.throwIfAborted();
            if (!res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)) await once(res, 'drain', { signal });
        }

        let stage: ChatStage = 'stream';
        let saved = false;
        let metering: ReturnType<typeof estimateUsage> | { model: string } = unusedChatUsage(options.model);
        try {
            if (res.destroyed) disconnect.abort();
            signal.throwIfAborted();
            res.set({
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-store, no-transform',
                'X-Accel-Buffering': 'no',
            });
            res.flushHeaders();
            await event('ready', {});
            const social = conversationalReply(message);
            stage = 'retrieval';
            const evidence = !social && retrieve ? await retrieve({ ...s, turn }, message, signal, history, next => { stage = next; }) : undefined;
            const answer = social ?? (evidence?.citations.length ? undefined : noKnowledgeReply(message, settings));
            if (answer) {
                stage = 'settlement';
                await finish('completed', answer, metering);
                saved = true;
                if (evidence?.report) await event('retrieval', evidence.report);
                await event('delta', { text: answer });
                await event('done', { limited: false });
                return;
            }
            if (evidence?.report) await event('retrieval', evidence.report);
            const output = privateOutputGuard([privatePolicy, settings.instructions], text => event('delta', { text }));
            stage = 'provider';
            metering = { model: options.model };
            const result = await streamReply(provider, {
                instructions: buildInstructions(business, settings.instructions, settings.contact, settings) + (evidence ? "\n" + evidence.instructions : ""),
                input: [...history, { role: 'user', content: evidence?.input ?? message }],
                maxOutput: options.maxOutput,
            }, signal, output.push, usage => {
                metering = estimateUsage(usage, options.model, options.inputRate, options.outputRate);
            }, () => { stage = 'stream'; });
            stage = 'settlement';
            await finish('completed', result.answer, { ...metering, ...(evidence ? { citations: evidence.citations } : {}) });
            saved = true;
            stage = 'stream';
            await output.flush();
            await event('done', { limited: result.limited });
        } catch (error) {
            const failure = disconnect.signal.aborted ? 'cancelled' : deadline.aborted ? 'timeout' : 'failed';
            if (!saved) {
                // Reservations remain charged if finalization fails. Never retry a generated reply.
                await finish(failure, null, metering).catch(async recoveryError => {
                    reportChatFailure(res.locals.requestId, 'recovery', recoveryError);
                    if ('singleAttempt' in metering) {
                        await rpc('ai_finish_unpublished', { tenant: s.tenant, bot: s.bot, thread: s.thread, turn, usage: metering })
                            .catch(error => reportChatFailure(res.locals.requestId, 'recovery', error));
                    }
                });
            }
            if (!res.destroyed && res.headersSent) {
                const diagnostic = reportChatFailure(res.locals.requestId, stage, error, deadline.aborted);
                res.write(`event: error\ndata: ${JSON.stringify({
                    message: failure === 'timeout' ? 'The response timed out.'
                        : 'The reply could not be saved or completed.',
                    ...diagnostic,
                })}\n\n`);
            }
        } finally {
            res.end();
        }
    });
}

export function createInternalChat(env: Env, provider: ChatProvider, retrieve?: Retrieve) {
    const features = runtimeFeatures(env);
    if (!features.testChat || !features.rpcKey || !env.OPENAI_CHAT_MODEL || !env.OPENAI_MAX_OUTPUT_TOKENS
        || !env.OPENAI_INPUT_USD_PER_MILLION || !env.OPENAI_OUTPUT_USD_PER_MILLION) {
        throw new Error('Private chat is not enabled with an approved budget');
    }
    const db = createClient(env.SUPABASE_URL, features.rpcKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (resource, init) => fetch(resource, { ...init, signal: AbortSignal.timeout(5000) }) },
    });
    return (app: Express) => registerInternalChat(app, provider, {
        production: env.NODE_ENV === 'production', maxOutput: env.OPENAI_MAX_OUTPUT_TOKENS!, model: env.OPENAI_CHAT_MODEL!,
        inputRate: env.OPENAI_INPUT_USD_PER_MILLION!, outputRate: env.OPENAI_OUTPUT_USD_PER_MILLION!,
        knowledge: features.knowledge && env.OPENAI_EMBEDDING_MODEL ? {
            model: env.OPENAI_EMBEDDING_MODEL, threshold: env.KNOWLEDGE_MIN_SIMILARITY ?? DEFAULT_KNOWLEDGE_MIN_SIMILARITY,
        } : undefined,
    }, async (name, args) => {
        const { data, error } = await db.rpc(name, args);
        if (error) {
            reportQuotaCheckViolation(name, error);
            throw mapChatRpcError(error.code, error.message, error.details);
        }
        return data;
    }, retrieve);
}
