import express, { type Express, type Response } from 'express';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { DEFAULT_KNOWLEDGE_MIN_SIMILARITY, empty, leadForm, leadSubmission, widgetChatMessage, widgetSettings, wooCartIntent, wooConsent, wooInteraction, WIDGET_ASSET_PATH, WIDGET_VERSION } from '@blue-lines/shared';
import type { Env } from '../env.js';
import { HttpError } from '../http-error.js';
import { chatQuotaError } from '../chat/quota.js';
import { reportChatFailure, type ChatStage } from '../chat/diagnostics.js';
import { reportQuotaCheckViolation } from '../chat/constraint-diagnostics.js';
import { reservationSchema } from '../chat/routes.js';
import type { ChatProvider, EmbedProvider } from '../chat/openai.js';
import { conversationalReply, noKnowledgeReply } from '../chat/conversation.js';
import { buildInstructions, estimateUsage, privateOutputGuard, privatePolicy, streamReply, unusedChatUsage } from '../chat/service.js';
import { createRetrieval, type Retrieve } from '../knowledge/retrieve.js';
import { meteredEmbeddings } from '../knowledge/store.js';
import { visitorTokens, type VisitorScope } from './tokens.js';
import { runtimeFeatures } from '../production.js';
import { widgetOrigin } from './config.js';
import { authorizeCart, shopTurn } from '../woocommerce/shopping.js';

const root = '/widget/v1';
type Rpc = (name: string, args?: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
type Options = {
    origins: string[]; secret: string; provider?: ChatProvider; maxOutput: number;
    support?: boolean; runtime?: 'production' | 'development';
    model: string; inputRate: number; outputRate: number; assetDir?: string;
    shopping?: { cart: boolean; order: boolean; embed?: (scope: VisitorScope, turn: string, query: string, signal: AbortSignal) => Promise<number[]> };
    retrieve?: (scope: VisitorScope, turn: string) => Retrieve;
};
const visitorSchema = z.object({ session: z.uuid(), tenant: z.uuid(), site: z.uuid(), bot: z.uuid(), publicId: z.uuid(),
    origin: z.string(), live: z.boolean(), widget: widgetSettings });
const citation = z.object({ id: z.number().int().min(1).max(3), title: z.string().max(180),
    url: z.string().max(1800).nullable(), documentReference: z.number().int().min(1).max(3).optional() });
const publicBot = z.object({ botId: z.uuid() }).strict();
const previousWidgetVersion = '0.6.1';
const connection = publicBot.extend({ widgetVersion: z.enum([WIDGET_VERSION, '0.8.0', '0.7.0', previousWidgetVersion]).optional() });
const supportReservation = reservationSchema.extend({ revision: z.number().int().nonnegative() });
const supportDenial = z.strictObject({ limit: z.literal(true), reason: z.string().optional(), detail: z.string().nullish() });
const supportHandoff = z.strictObject({ handling: z.enum(['requested', 'human']) });
const reservationFields = new Set([
    ...Object.keys(supportReservation.shape), ...Object.keys(reservationSchema.shape.settings.shape), 'role', 'content',
]);

function reportInvalidReservation(requestId: string, error: z.ZodError) {
    // Only schema-defined paths are safe. Issue messages, values and unknown keys can contain visitor data.
    const issues = error.issues.slice(0, 10).map(issue => ({
        code: issue.code,
        path: issue.path.map(key => typeof key === 'number' || (typeof key === 'string' && reservationFields.has(key))
            ? key : '[unknown]').join('.') || '$',
    }));
    console.error('Invalid widget reservation', { requestId, issues });
}

const history = z.object({ widget: widgetSettings, publicId: z.uuid(), messages: z.array(z.object({
    id: z.uuid().optional(), role: z.enum(['user','assistant','agent']), content: z.string().max(32000), citations: z.array(citation).max(3),
    createdAt: z.string().optional(),
})).max(60) });
const customerHistory = history.extend({
    handling: z.enum(['ai','requested','human']), status: z.enum(['open','pending','resolved','closed']), streaming: z.boolean(),
    leadForm: leadForm.nullable(), leadFormRevision: z.uuid().nullable(), leadSaved: z.boolean(),
});
const scopeArgs = (s: VisitorScope) => ({ sid: s.session, tenant: s.tenant, site: s.site, bot: s.bot,
    request_origin: s.origin, uses_live: s.live });

function normalizeConfig(data: unknown, selectedOrigin: string) {
    const result = widgetSettings.safeParse(data);
    if (!result.success || !result.data.domains.includes(widgetOrigin(selectedOrigin)?.hostname ?? '')) {
        throw new HttpError(404, 'Widget is not available for this site');
    }
    return result.data;
}

function mockReply(language: string | undefined): ChatProvider {
    const text = language === 'ur' ? 'یہ ایک فرضی جواب ہے۔ کاروباری معلومات کی تصدیق نہیں کی گئی۔'
        : language === 'ur-Latn' ? 'Yeh aik demo jawab hai. Business maloomat ki tasdeeq nahin hui.'
            : 'This is a **mock response**. No business information was verified.';
    return async function* (_request, signal) {
        for (const word of text.split(' ')) {
            await delay(22, undefined, { signal });
            yield { type: 'delta', text: word + ' ' };
        }
        yield { type: 'done', usage: { input_tokens: 0, output_tokens: 0 }, limited: false };
    };
}

export function registerWidget(app: Express, options: Options, rpc: Rpc) {
    const tokens = visitorTokens(options.secret);
    const live = Boolean(options.provider);
    const support = Boolean(options.support && live);
    const widgetSupport = (scope: VisitorScope, operation: string, payload = {}, signal?: AbortSignal) =>
        rpc('support_widget', { ...scopeArgs(scope), operation, payload }, signal);
    const sendState = (res: Response, data: unknown) => {
        res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
        res.end(`event: done\ndata: ${JSON.stringify(data)}\n\n`);
    };
    if (options.assetDir) {
        for (const [path, file] of [[WIDGET_ASSET_PATH, 'widget.js'], ['/widget/assets/0.8.0/widget.js', 'legacy/0.8.0.js'],
            ['/widget/assets/0.7.0/widget.js', 'legacy/0.7.0.js'],
            [`/widget/assets/${previousWidgetVersion}/widget.js`, `legacy/${previousWidgetVersion}.js`]]) {
            app.get(path, cors({ origin: options.origins, methods: ['GET', 'HEAD'] }), (_req, res, next) => {
                res.vary('Origin');
                res.set({ 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'public, max-age=31536000, immutable' });
                res.sendFile(file, { root: options.assetDir!, cacheControl: false }, error => {
                    if (error) {
                        if (!res.headersSent) res.setHeader('Cache-Control', 'no-store');
                        next(new HttpError(404, 'Build the widget assets first'));
                    }
                });
            });
        }
    }
    app.use(root, (req, res, next) => {
        const origin = req.get('Origin');
        res.vary('Origin');
        if (!origin || !options.origins.includes(origin) || !widgetOrigin(origin)) throw new HttpError(403, 'Origin is not allowed');
        res.set({ 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'cross-origin' });
        next();
    }, cors({ origin: options.origins, methods: ['GET','POST','DELETE','OPTIONS'], allowedHeaders: ['Content-Type','Authorization'] }),
    rateLimit({ windowMs: 60000, limit: 90, standardHeaders: 'draft-8', legacyHeaders: false }),
    express.json({ limit: '8kb', inflate: false }));

    app.post(root + '/connection', async (req, res) => {
        const { botId, widgetVersion } = connection.parse(req.body);
        const origin = req.get('Origin')!;
        normalizeConfig(await rpc('widget_connection_status', { public_id: botId, host: widgetOrigin(origin)!.hostname }), origin);
        res.json({ publicId: botId, widgetVersion: widgetVersion ?? (options.runtime ? previousWidgetVersion : WIDGET_VERSION), mock: !live, ...(options.runtime ? { runtime: options.runtime } : {}) });
    });

    app.post(root + '/init', async (req, res) => {
        const { botId } = publicBot.parse(req.body);
        const origin = req.get('Origin')!;
        const raw = await rpc('widget_open', { public_id: botId, request_origin: origin,
            host: widgetOrigin(origin)!.hostname, fingerprint: tokens.fingerprint(req.ip ?? 'unknown'), uses_live: live });
        const stored = visitorSchema.safeParse(raw);
        if (!stored.success) throw new HttpError(404, 'Published widget is not available');
        const { widget, ...scope } = stored.data;
        if (scope.publicId !== botId || scope.origin !== origin || scope.live !== live) throw new HttpError(404, 'Published widget is not available');
        if (support) {
            await widgetSupport(scope, 'enable_resume');
            const state = customerHistory.parse(await widgetSupport(scope, 'history'));
            res.json({ ...state, publicId: botId, token: tokens.issue(scope), resume: tokens.issue(scope, Date.now(), true),
                widget: normalizeConfig(widget, origin), support: true, mock: !live });
            return;
        }
        res.json({ publicId: botId, token: tokens.issue(scope), widget: normalizeConfig(widget, origin), messages: [], mock: !live });
    });

    if (support) app.post(root + '/resume', async (req, res) => {
        empty.parse(req.body);
        const raw = /^Bearer ([^\s]+)$/.exec(req.get('Authorization') ?? '')?.[1];
        const scope = raw && tokens.verify(raw, req.get('Origin')!, live, Date.now(), true);
        if (!scope) throw new HttpError(401, 'Visitor session is missing or expired');
        const result = z.object({ publicId: z.uuid() }).parse(await widgetSupport(scope, 'resume'));
        if (result.publicId !== scope.publicId) throw new HttpError(404, 'Visitor session unavailable');
        res.json({ ...result, token: tokens.issue(scope) });
    });

    app.use(root, (req, res, next) => {
        const raw = /^Bearer ([^\s]+)$/.exec(req.get('Authorization') ?? '')?.[1];
        const scope = raw && tokens.verify(raw, req.get('Origin')!, live);
        if (!scope) throw new HttpError(401, 'Visitor session is missing or expired');
        res.locals.visitor = scope;
        next();
    });
    const visitor = (res: Response) => res.locals.visitor as VisitorScope;

    const activity = (s: VisitorScope, operation: string, payload: object = {}) =>
        rpc('woo_activity', { ...scopeArgs(s), operation, payload });
    if (options.shopping && live) {
        if (options.shopping.cart) app.post(root + '/shopping-cart-check', async (req, res) => {
            const { id, variation } = wooCartIntent.parse(req.body);
            const s = visitor(res);
            const signal = AbortSignal.timeout(12_000);
            const allowed = await authorizeCart(id, variation, () => rpc('woo_widget',
                { ...scopeArgs(s), filters: { ids: [id] } }, signal), signal);
            if (!allowed) throw new HttpError(409, 'Cart item is no longer available through the assistant');
            res.status(204).end();
        });
        app.post(root + '/shopping-consent', async (req, res) => {
            const body = wooConsent.parse(req.body);
            res.json({ enabled: await activity(visitor(res), 'consent', body) === true });
        });
        app.post(root + '/shopping-interaction', async (req, res) => {
            const { kind, ...payload } = wooInteraction.parse(req.body);
            await activity(visitor(res), kind, payload);
            res.status(204).end();
        });
    }
    app.get(root + '/session', async (_req, res) => {
        const s = visitor(res);
        const result = support
            ? customerHistory.parse(await widgetSupport(s, 'history'))
            : history.parse(await rpc('widget_session', { ...scopeArgs(s), action: 'history' }));
        if (result.publicId !== s.publicId) throw new HttpError(404, 'Visitor session unavailable');
        res.json({ ...result, publicId: result.publicId, widget: normalizeConfig(result.widget, s.origin),
            messages: result.messages, mock: !live, ...(support ? { support: true } : {}) });
    });
    app.delete(root + '/session', async (_req, res) => {
        if (support) await widgetSupport(visitor(res), 'close');
        else await rpc('widget_session', { ...scopeArgs(visitor(res)), action: 'close' });
        res.status(204).end();
    });
    if (support) {
        app.post(root + '/handover', async (req, res) => {
            empty.parse(req.body);
            res.json(await widgetSupport(visitor(res), 'request'));
        });
        app.post(root + '/lead', async (req, res) => {
            res.json(await widgetSupport(visitor(res), 'lead', leadSubmission.parse(req.body)));
        });
    }
    app.post(root + '/messages', async (req, res) => {
        const { message, requestId } = widgetChatMessage.parse(req.body);
        const scope = visitor(res);
        const args = scopeArgs(scope);
        const disconnect = new AbortController();
        res.once('close', () => disconnect.abort());
        const fingerprint = tokens.fingerprint(req.ip ?? 'unknown');
        let raw: unknown;
        try {
            raw = live
                ? await rpc('widget_submit', { ...args, support, request_id: requestId ?? null, message, fingerprint, output_limit: options.maxOutput })
                : await rpc('widget_begin', { ...args, message, fingerprint, output_limit: options.maxOutput, project_limit: null });
        } catch (error) {
            reportChatFailure(res.locals.requestId, 'reservation', error);
            throw error;
        }
        if (z.strictObject({ duplicate: z.literal(true) }).safeParse(raw).success) {
            throw new HttpError(409, 'This message was already received. Refresh the conversation.', { code: 'duplicate_message' });
        }
        if (support) {
            const denial = supportDenial.safeParse(raw);
            if (denial.success) {
                const error = chatQuotaError(denial.data.reason, denial.data.detail ?? undefined);
                reportChatFailure(res.locals.requestId, 'reservation', error);
                throw error;
            }
            const handoff = supportHandoff.safeParse(raw);
            if (handoff.success) { sendState(res, handoff.data); return; }
        }
        const data = (support ? supportReservation : reservationSchema).safeParse(raw);
        if (!data.success) {
            reportInvalidReservation(res.locals.requestId, data.error);
            const known = reservationSchema.pick({ turn: true }).safeParse(raw);
            if (known.success) await rpc('ai_finish_unpublished', {
                tenant: scope.tenant, bot: scope.bot, thread: scope.session, turn: known.data.turn, usage: unusedChatUsage(options.model),
            }).catch(error => reportChatFailure(res.locals.requestId, 'recovery', error));
            throw new HttpError(503, 'Published assistant unavailable');
        }
        const { turn, business, settings, history: prior } = data.data;
        const revision = 'revision' in data.data ? data.data.revision : undefined;
        let stage: ChatStage = 'stream';
        const setStage = (next: ChatStage) => { stage = next; };
        const deadline = AbortSignal.timeout(30_000);
        const guardFailure = new AbortController();
        const handoff = new AbortController();
        const signal = AbortSignal.any([deadline, disconnect.signal, handoff.signal, guardFailure.signal]);
        const guardTurn = async () => {
            if (!support) return;
            const result = z.object({ active: z.boolean() }).parse(
                await widgetSupport(scope, 'guard', { revision }, signal));
            if (!result.active) handoff.abort();
            signal.throwIfAborted();
        };
        const watch = async () => {
            try {
                while (!signal.aborted) {
                    await delay(1500, undefined, { signal });
                    await guardTurn();
                }
            } catch (error) {
                if (!signal.aborted) guardFailure.abort(error);
            }
        };
        const finish = async (result: string, answer: string | null, usage: unknown, fallback?: boolean) => {
            if (!support) {
                await rpc('widget_finish', { ...args, turn, result, answer, usage });
                return true;
            }
            const final = await widgetSupport(scope, 'finish', { turn, revision, result, answer, usage, fallback });
            return z.object({ accepted: z.boolean() }).parse(final).accepted;
        };
        const send = async (event: string, payload: unknown) => {
            signal.throwIfAborted();
            if (!res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)) await once(res, 'drain', { signal });
        };
        let metering: object = unusedChatUsage(options.model);
        let saved = false;
        try {
            if (res.destroyed) disconnect.abort();
            signal.throwIfAborted();
            res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no', 'Cache-Control': 'no-store, no-transform' });
            res.flushHeaders();
            await send('ready', {});
            stage = 'support-guard';
            await guardTurn();
            const social = conversationalReply(message);
            if (support) void watch();
            stage = 'catalog';
            const shopping = !social && options.shopping && live
                ? await shopTurn(message, prior, settings.language, filters => rpc('woo_widget', { ...args, filters }, signal),
                    options.shopping, signal, query => options.shopping!.embed?.(scope, turn, query, signal) ?? Promise.reject()) : undefined;
            if (shopping) {
                stage = 'support-guard';
                await guardTurn();
                stage = 'settlement';
                const accepted = await finish('completed', shopping.answer, metering, false);
                saved = true;
                if (!accepted) handoff.abort();
                const optedIn = await activity(scope, 'preference').catch(() => undefined);
                const tracked = optedIn === true && await activity(scope, 'reply', {
                    turn, searched: shopping.searched ?? false, products: shopping.products?.map(p => p.id) ?? [],
                    checkout: shopping.commerce?.action === 'checkout',
                }).catch(() => false) === true;
                stage = 'stream';
                await send('delta', { text: shopping.answer });
                await send('done', { citations: [], products: shopping.products, commerce: shopping.commerce, nextPage: shopping.nextPage,
                    analytics: typeof optedIn === 'boolean' ? { enabled: optedIn, turn: tracked ? turn : undefined } : undefined });
                return;
            }
            stage = 'retrieval';
            const evidence = !social && options.retrieve ? await options.retrieve(scope, turn)(
                { tenant: scope.tenant, site: scope.site, bot: scope.bot, actor: scope.session, thread: scope.session, turn }, message, signal, prior, setStage,
            ) : undefined;
            const answer = social ?? ((evidence || options.provider) && !evidence?.citations.length
                ? noKnowledgeReply(message, settings) : undefined);
            if (answer) {
                stage = 'settlement';
                const accepted = await finish('completed', answer, metering, social ? undefined : true);
                saved = true;
                if (!accepted) handoff.abort();
                stage = 'stream';
                await send('delta', { text: answer });
                await send('done', { citations: [] });
                return;
            }
            const guard = privateOutputGuard([privatePolicy, settings.instructions], text => send('delta', { text }));
            stage = 'support-guard';
            await guardTurn();
            stage = 'provider';
            metering = { model: options.model };
            const result = await streamReply(options.provider ?? mockReply(settings.language), {
                instructions: buildInstructions(business, settings.instructions, settings.contact, settings) + '\n' + (evidence?.instructions ?? ''),
                input: [...prior, { role: 'user', content: evidence?.input ?? message }],
                maxOutput: options.maxOutput,
            }, signal, guard.push, usage => {
                metering = estimateUsage(usage, options.model, options.inputRate, options.outputRate);
            }, () => setStage('stream'));
            stage = 'settlement';
            const citations = evidence?.citations ?? [];
            const accepted = await finish('completed', result.answer, { ...metering, citations }, false);
            saved = true;
            if (!accepted) {
                handoff.abort();
                signal.throwIfAborted();
            }
            stage = 'stream';
            await guard.flush();
            await send('done', { citations, limited: result.limited });
        } catch (error) {
            const failure = !handoff.signal.aborted && !disconnect.signal.aborted
                ? reportChatFailure(res.locals.requestId, guardFailure.signal.aborted ? 'support-guard' : stage,
                    guardFailure.signal.reason ?? error, deadline.aborted) : undefined;
            if (!saved) await finish(disconnect.signal.aborted || handoff.signal.aborted ? 'cancelled' : deadline.aborted ? 'timeout' : 'failed',
                null, metering).catch(async recoveryError => {
                    reportChatFailure(res.locals.requestId, 'recovery', recoveryError);
                    if ('singleAttempt' in metering) {
                        await rpc('ai_finish_unpublished', {
                            tenant: scope.tenant, bot: scope.bot, thread: scope.session, turn, usage: metering,
                        }).catch(error => reportChatFailure(res.locals.requestId, 'recovery', error));
                    }
                });
            if (!res.destroyed && res.headersSent) res.write(handoff.signal.aborted
                ? 'event: done\ndata: {"interrupted":true}\n\n' : `event: error\ndata: ${JSON.stringify(failure)}\n\n`);
        } finally { disconnect.abort(); res.end(); }
    });
    app.use(root, (_req, _res, next) => next(new HttpError(404, 'Widget route not found')));
}

export function createDevelopmentWidget(env: Env, provider?: ChatProvider, embed?: EmbedProvider) {
    if (env.NODE_ENV !== 'development' || env.WIDGET_DEV_ENABLED !== 'true' || !env.SUPABASE_CHAT_RPC_SERVICE_KEY ||
        !env.WIDGET_SESSION_SIGNING_KEY || !env.WIDGET_DEV_ORIGINS || Boolean(provider) !== (env.WIDGET_DEV_LIVE === 'true')) {
        throw new Error('Development widget is disabled');
    }
    return createWidget(env, env.SUPABASE_CHAT_RPC_SERVICE_KEY, env.WIDGET_DEV_ORIGINS, env.WIDGET_SESSION_SIGNING_KEY, provider, embed);
}

export function createProductionWidget(env: Env, provider: ChatProvider, embed: EmbedProvider) {
    const features = runtimeFeatures(env);
    if (env.NODE_ENV !== 'production' || !features.widget || !features.rag || !features.rpcKey ||
        !env.PRODUCTION_WIDGET_ORIGINS || !env.PRODUCTION_WIDGET_SIGNING_KEY) {
        throw new Error('Production widget is disabled');
    }
    return createWidget(env, features.rpcKey, env.PRODUCTION_WIDGET_ORIGINS, env.PRODUCTION_WIDGET_SIGNING_KEY, provider, embed);
}

function createWidget(env: Env, key: string, origins: string[], secret: string, provider?: ChatProvider, embed?: EmbedProvider) {
    const db = createClient(env.SUPABASE_URL, key, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (url, init) => {
            const deadline = AbortSignal.timeout(8000);
            return fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline });
        } },
    });
    const rpc: Rpc = async (name, args, signal) => {
        const query = db.rpc(name, args);
        const { data, error } = await (signal ? query.abortSignal(signal) : query);
        if (error) {
            reportQuotaCheckViolation(name, error);
            if (error.code === '22023') throw new HttpError(400, 'Check the submitted fields and try again');
            if (error.code === '54000') throw chatQuotaError(error.message, error.details);
            if (error.code === '55P03') throw new HttpError(409, 'A reply is already running');
            if (error.code === 'P0002') throw new HttpError(404, 'Widget or session unavailable');
            throw new HttpError(503, 'Widget is unavailable');
        }
        return data;
    };
    return (app: Express) => registerWidget(app, {
        origins, secret, provider, support: runtimeFeatures(env).widgetSupport,
        runtime: env.NODE_ENV === 'production' ? 'production' : 'development',
        assetDir: resolve(env.WIDGET_ASSET_DIR ?? '../widget/dist'), maxOutput: env.OPENAI_MAX_OUTPUT_TOKENS ?? 512,
        model: provider ? env.OPENAI_CHAT_MODEL! : 'local-mock', inputRate: env.OPENAI_INPUT_USD_PER_MILLION ?? 0,
        outputRate: env.OPENAI_OUTPUT_USD_PER_MILLION ?? 0,
        shopping: env.PRODUCTION_WOOCOMMERCE_SHOPPING_ENABLED === 'true' ? {
            cart: env.PRODUCTION_WOOCOMMERCE_CART_ENABLED === 'true',
            order: env.PRODUCTION_WOOCOMMERCE_ORDER_TRACKING_ENABLED === 'true',
            embed: embed && env.WOOCOMMERCE_EMBEDDINGS_ENABLED === 'true' ? async (scope, turn, query, signal) => {
                const meter = meteredEmbeddings({ rpc: (name, p, requestSignal) => name === 'knowledge_reserve'
                    ? rpc('widget_reserve', { ...scopeArgs(scope), turn, amount: p?.amount, project_limit: null, mode: 'embedding' }, requestSignal)
                    : rpc('knowledge_embed_finish', p, requestSignal) }, embed, {
                    model: env.OPENAI_EMBEDDING_MODEL!, usdPerMillion: env.OPENAI_EMBEDDING_USD_PER_MILLION!,
                });
                const [vector] = await meter.embed({ tenant: scope.tenant, site: scope.site, bot: scope.bot,
                    actor: scope.session, thread: scope.session, turn }, [query], signal);
                return vector;
            } : undefined,
        } : undefined,
        retrieve: embed && provider && runtimeFeatures(env).rag ? (scope, turn) => {
            const model = env.OPENAI_EMBEDDING_MODEL!;
            const args = scopeArgs(scope);
            const scoped: Rpc = (name, p = {}, signal) => {
                if (name === 'knowledge_hybrid_search') return rpc('widget_hybrid_search',
                    { ...args, query_vector: p.query_vector, query_text: p.query_text, embedding_model: p.embedding_model, threshold: p.threshold }, signal);
                if (name === 'knowledge_reserve') return rpc('widget_reserve',
                    { ...args, turn, amount: p.amount, project_limit: null, mode: p.mode }, signal);
                if (name === 'chat_test_reserve_context') return rpc('widget_reserve',
                    { ...args, turn, amount: p.amount, project_limit: null, mode: 'context' }, signal);
                if (name === 'knowledge_embed_finish') return rpc(name, p, signal);
                throw new Error('Unexpected widget retrieval operation');
            };
            const store = { rpc: scoped };
            const meter = meteredEmbeddings(store, embed, { model, usdPerMillion: env.OPENAI_EMBEDDING_USD_PER_MILLION! });
            return createRetrieval(store, meter, model, env.KNOWLEDGE_MIN_SIMILARITY ?? DEFAULT_KNOWLEDGE_MIN_SIMILARITY, 'widget');
        } : undefined,
    }, rpc);
}
