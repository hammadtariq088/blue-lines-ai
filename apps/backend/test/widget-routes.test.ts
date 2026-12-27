import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { starterDraft, widgetSnippet, WIDGET_ASSET_PATH, WIDGET_VERSION } from '@blue-lines/shared';
import { createApp } from '../src/app.js';
import { envSchema } from '../src/env.js';
import { createProductionWidget, registerWidget } from '../src/widget/routes.js';
import { visitorTokens, type VisitorScope } from '../src/widget/tokens.js';
import { HttpError } from '../src/http-error.js';

const secret = 'a4'.repeat(32);
const origin = 'https://widget.example.org';
const scope: VisitorScope = {
    session: '11111111-1111-4111-8111-111111111111', tenant: '22222222-2222-4222-8222-222222222222',
    site: '33333333-3333-4333-8333-333333333333', bot: '44444444-4444-4444-8444-444444444444',
    publicId: '55555555-5555-4555-8555-555555555555', origin, live: false,
};
const turn = '66666666-6666-4666-8666-666666666666';
const widget = starterDraft('Fixture widget', 'widget.example.org').widget;
const tokens = visitorTokens(secret);
const environment = { PORT: 4000, SUPABASE_URL: 'https://supabase.example.invalid',
    SUPABASE_ANON_KEY: 'fixture-public-api-key', CORS_ORIGINS: [origin] };
const header = { Origin: origin };
const publishedSettings = {
    instructions: 'Protected instructions', contact: '', dailyTokens: 100000, requestsPerMinute: 3,
    personality: 'professional', language: 'en', supportMessage: '',
};
const quotaFields = { knowledgeDailyTokens: 42000, catalogDailyTokens: 21000, monthlyUsd: 12.5 };

function fixture(nodeEnv: 'production' | 'test' = 'test', productionEnabled = false) {
    const visitor = { ...scope, live: productionEnabled };
    const provider = productionEnabled ? async function* () {
        yield { type: 'done' as const, usage: { input_tokens: 0, output_tokens: 0 }, limited: false };
    } : undefined;
    const rpc = vi.fn(async (name: string, args?: Record<string, unknown>): Promise<unknown> => {
        if (name === 'widget_open') return { ...visitor, widget, draft_ai: 'private fixture', published_ai: 'private too' };
        if (name === 'widget_connection_status') return args?.public_id === scope.publicId ? widget : null;
        if (name === 'widget_session') {
            if (args?.sid !== scope.session || args?.tenant !== scope.tenant || args?.uses_live !== visitor.live) throw new HttpError(404, 'Session unavailable');
            return { widget, publicId: scope.publicId, messages: [], privateSettings: 'private fixture' };
        }
        if (name === 'widget_begin' || name === 'widget_submit') return { turn, business: 'Fixture', history: [], settings: publishedSettings };
        return null;
    });
    const app = createApp({ ...environment, NODE_ENV: nodeEnv, PRODUCTION_WIDGET_ENABLED: productionEnabled ? 'true' : undefined }, async () => { throw new HttpError(401, 'Invalid or expired token'); }, undefined, instance => registerWidget(instance, {
        origins: [origin], secret, provider, maxOutput: 512, model: 'local-mock', inputRate: 0, outputRate: 0,
    }, rpc));
    return { app, rpc };
}

async function request(app: ReturnType<typeof createApp>, method: string, path: string, headers: Record<string, string> = {}, payload?: object) {
    const server = createServer(app);
    let wire = '';
    const socket = new Duplex({
        read() {},
        write(chunk, _encoding, done) { wire += chunk.toString(); done(); },
    });
    Object.assign(socket, { remoteAddress: '127.0.0.1', setTimeout: () => socket });
    const finished = new Promise<void>(resolve => socket.once('finish', resolve));
    const body = payload ? JSON.stringify(payload) : '';
    server.emit('connection', socket);
    const rest = Object.entries(headers).map(([k,v]) => `${k}: ${v}\r\n`).join('');
    socket.push(`${method} ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n${rest}Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    await finished;
    return wire;
}

describe('development widget security boundary', () => {
    it('rejects development activation and keeps production widget routes off by default', async () => {
        expect(envSchema.safeParse({ ...environment, NODE_ENV: 'production', CORS_ORIGINS: origin,
            WIDGET_DEV_ENABLED: 'true', WIDGET_SESSION_SIGNING_KEY: secret, WIDGET_DEV_ORIGINS: origin,
            SUPABASE_CHAT_RPC_SERVICE_KEY: 'not-a-real-service-key' }).success).toBe(false);
        const { app, rpc } = fixture('production');
        expect(await request(app, 'POST', '/widget/v1/init', header, { botId: scope.publicId })).toMatch(/^HTTP\/1.1 404/);
        expect(await request(app, 'POST', '/widget/v1/connection', header, { botId: scope.publicId })).toMatch(/^HTTP\/1.1 404/);
        expect(await request(app, 'GET', WIDGET_ASSET_PATH, header)).toMatch(/^HTTP\/1.1 404/);
        expect(rpc).not.toHaveBeenCalled();
    });
    it('checks the published connection with strict origin and body checks and creates no session', async () => {
        const { app, rpc } = fixture();
        const path = '/widget/v1/connection';
        expect(await request(app, 'POST', path, {}, { botId: scope.publicId })).toMatch(/^HTTP\/1.1 403/);
        expect(await request(app, 'POST', path, header, { botId: scope.publicId, key: 'unexpected' })).toMatch(/^HTTP\/1.1 400/);
        expect(rpc).not.toHaveBeenCalled();
        const wire = await request(app, 'POST', path, header, { botId: scope.publicId });
        expect(wire).toMatch(/^HTTP\/1.1 200/);
        expect(wire.toLowerCase()).toContain('access-control-allow-origin: ' + origin);
        expect(wire).toContain(JSON.stringify({ publicId: scope.publicId, widgetVersion: WIDGET_VERSION, mock: true }));
        expect(wire).not.toMatch(/"token"|"widget"|"messages"/);
        expect(rpc).toHaveBeenCalledExactlyOnceWith('widget_connection_status', {
            public_id: scope.publicId, host: 'widget.example.org',
        });
        expect(await request(app, 'POST', path, header, { botId: scope.bot })).toMatch(/^HTTP\/1.1 404/);
    });
    it('issues bound expiring tokens and refuses modification, wrong origin and live escalation', () => {
        const now = 135000;
        const token = tokens.issue(scope, now);
        expect(tokens.verify(token, origin, false, now)).toEqual(scope);
        expect(tokens.verify(token, origin, false, now + 900000)).toBeUndefined();
        expect(tokens.verify(token, 'https://wrong.example.org', false, now)).toBeUndefined();
        expect(tokens.verify(token, origin, true, now)).toBeUndefined();
        expect(tokens.verify('a' + token, origin, false, now)).toBeUndefined();
        assertSnippet();
    });
    it('keeps origin rejection and visitor authentication separate', async () => {
        const { app, rpc } = fixture();
        expect(await request(app, 'POST', '/widget/v1/init', { Origin: 'https://wrong.example.org' }, { botId: scope.publicId })).toMatch(/^HTTP\/1.1 403/);
        expect(await request(app, 'GET', '/widget/v1/session', { ...header, Authorization: 'Bearer ' + scope.publicId })).toMatch(/^HTTP\/1.1 401/);
        expect(rpc).not.toHaveBeenCalled();
    });
    it('serves published widget fields only and binds data operations to the signed session', async () => {
        const { app, rpc } = fixture();
        const result = await request(app, 'POST', '/widget/v1/init', header, { botId: scope.publicId });
        expect(result).toMatch(/^HTTP\/1.1 200/);
        expect(result.toLowerCase()).toContain('cache-control: no-store');
        expect(result).toContain('Fixture widget');
        expect(result).not.toMatch(/draft_ai|published_ai|private fixture|private too/);
        const stolen = tokens.issue({ ...scope, session: turn });
        const token = tokens.issue(scope);
        expect(await request(app, 'GET', '/widget/v1/session', { ...header, Authorization: 'Bearer ' + stolen })).toMatch(/^HTTP\/1.1 404/);
        expect(await request(app, 'GET', '/widget/v1/session', { ...header, Authorization: 'Bearer ' + token })).toMatch(/^HTTP\/1.1 200/);
        expect(rpc).toHaveBeenLastCalledWith('widget_session', {
            sid: scope.session, tenant: scope.tenant, site: scope.site, bot: scope.bot, request_origin: origin, uses_live: false, action: 'history',
        });
    });
    it('streams a mock reply through reservation and finalization without private instructions', async () => {
        const { app, rpc } = fixture();
        const auth = { ...header, Authorization: 'Bearer ' + tokens.issue(scope) };
        const result = await request(app, 'POST', '/widget/v1/messages', auth, { message: 'What services do you offer?' });
        expect(result).toMatch(/^HTTP\/1.1 200/);
        expect(result).toContain('event: delta');
        expect(result).toContain('event: done');
        expect(result).not.toContain('Protected instructions');
        expect(result).not.toContain('event: retrieval');
        expect(rpc).toHaveBeenLastCalledWith('widget_finish', expect.objectContaining({
            turn, sid: scope.session, result: 'completed', usage: expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
        }));
        const greeting = await request(app, 'POST', '/widget/v1/messages', auth, { message: 'Assalam o Alaikum' });
        expect(greeting).toContain('Wa alaikum assalam!');
        expect(greeting).not.toContain('event: retrieval');
        rpc.mockRejectedValueOnce(new HttpError(429, 'Chat limit reached'));
        expect(await request(app, 'POST', '/widget/v1/messages', auth, { message: 'hello' })).toMatch(/^HTTP\/1.1 429/);
    });
});

function assertSnippet() {
    expect(widgetSnippet('http://127.0.0.1:4000', scope.publicId)).toContain(WIDGET_ASSET_PATH);
    expect(widgetSnippet('https://widget.example.org', scope.publicId)).toContain('data-blai-bot="' + scope.publicId);
    expect(() => widgetSnippet('javascript:alert(1)', scope.publicId)).toThrow();
}

it('isolates production visitor sessions and streams public responses without private test access', async () => {
    const { app, rpc } = fixture('production', true);
    expect(await request(app, 'POST', '/widget/v1/init', { Origin: origin + ':444' }, { botId: scope.publicId })).toMatch(/^HTTP\/1.1 403/);
    const opened = await request(app, 'POST', '/widget/v1/init', header, { botId: scope.publicId });
    expect(opened).toMatch(/^HTTP\/1.1 200/);
    const token = /"token":"([^"]+)"/.exec(opened)?.[1];
    expect(tokens.verify(token!, origin, true)).toEqual({ ...scope, live: true });
    expect(await request(app, 'GET', '/widget/v1/session', { ...header, Authorization: 'Bearer ' + tokens.issue(scope) })).toMatch(/^HTTP\/1.1 401/);
    expect(await request(app, 'GET', '/widget/v1/session', { ...header, Authorization: 'Bearer ' + tokens.issue({ ...scope, live: true, session: turn }) })).toMatch(/^HTTP\/1.1 404/);
    const auth = { ...header, Authorization: 'Bearer ' + token };
    expect(await request(app, 'GET', `/api/organizations/${scope.tenant}/websites/${scope.site}/internal-chat/chatbots`, auth)).toMatch(/^HTTP\/1.1 401/);
    const stream = await request(app, 'POST', '/widget/v1/messages', auth, { message: 'Hello' });
    expect(stream).toContain('text/event-stream');
    expect(stream).toContain('event: done');
    expect(rpc).toHaveBeenLastCalledWith('widget_finish', expect.objectContaining({
        sid: scope.session, uses_live: true, result: 'completed',
    }));
});

describe('production support widget', () => {
    const liveScope = { ...scope, live: true };
    function supportFixture(handling: 'human' | 'ai', active = true) {
        const provider = vi.fn(async function* () {
            yield { type: 'done' as const, usage: { input_tokens: 0, output_tokens: 0 }, limited: false };
        });
        const rpc = vi.fn(async (name: string, args?: Record<string, unknown>): Promise<unknown> => {
            if (name === 'widget_open') return { ...liveScope, widget };
            if (name === 'ai_finish_unpublished') return null;
            if (name === 'widget_connection_status') return widget;
            switch (name === 'widget_submit' ? 'begin' : args?.operation) {
                case 'enable_resume': return {};
                case 'resume': return { publicId: scope.publicId };
                case 'history': return { widget, publicId: scope.publicId, handling, status: 'open', streaming: false,
                    leadSaved: false, leadForm: null, leadFormRevision: null, messages: [], email: 'unexpected@example.invalid' };
                case 'begin': return handling === 'human' ? { handling } : { turn, revision: 1, business: 'Fixture', history: [],
                    settings: publishedSettings };
                case 'guard': return { active };
                case 'lead': return { saved: true };
                case 'finish': return { accepted: active };
            }
            throw new Error('Unexpected support call');
        });
        const app = createApp({ ...environment, NODE_ENV: 'production', PRODUCTION_WIDGET_ENABLED: 'true' }, undefined, undefined,
            instance => registerWidget(instance, { origins: [origin], secret, provider, support: true, runtime: 'production',
                maxOutput: 512, model: 'fixture', inputRate: 0, outputRate: 0 }, rpc));
        return { app, provider, rpc };
    }

    const send = (app: ReturnType<typeof createApp>, message = 'Hello') => request(app, 'POST', '/widget/v1/messages',
        { ...header, Authorization: 'Bearer ' + tokens.issue(liveScope) }, { message });
    const reservation = (support: boolean, settings: object) => ({
        turn, business: 'Fixture', history: [], settings, ...(support ? { revision: 1 } : {}),
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    const productionEnv = (support: boolean) => envSchema.parse({
        ...environment, NODE_ENV: 'production', CORS_ORIGINS: origin,
        PRODUCTION_WIDGET_ENABLED: 'true', PRODUCTION_HYBRID_RAG_ENABLED: 'true', PRODUCTION_KNOWLEDGE_ENABLED: 'true',
        SUPPORT_WORKSPACE_ENABLED: String(support), PRODUCTION_WIDGET_SUPPORT_ENABLED: String(support),
        PRODUCTION_WIDGET_SIGNING_KEY: secret, PRODUCTION_WIDGET_ORIGINS: origin,
        SUPABASE_PRODUCTION_RPC_KEY: 'fixture-production-rpc-key', OPENAI_API_KEY: 'sk-fixture-not-a-real-token',
        OPENAI_CHAT_MODEL: 'fixture', OPENAI_EMBEDDING_MODEL: 'fixture', OPENAI_MAX_OUTPUT_TOKENS: 512,
        OPENAI_INPUT_USD_PER_MILLION: 1, OPENAI_OUTPUT_USD_PER_MILLION: 2, OPENAI_EMBEDDING_USD_PER_MILLION: 1,
    });
    describe.each([false, true])('widget support enabled %s', support => {
        const setup = () => support ? supportFixture('ai') : fixture('production', true);
        it.each([{}, quotaFields, { monthlyUsd: 5 }])('accepts published settings with quota overrides %o', async overrides => {
            const { app, rpc } = setup();
            rpc.mockResolvedValueOnce(reservation(support, { ...publishedSettings, ...overrides }));
            const wire = await send(app);
            expect(wire).toMatch(/^HTTP\/1.1 200/);
            expect(wire).toContain('event: done');
            expect(wire).not.toContain('Protected instructions');
            expect(wire).not.toContain('monthlyUsd');
            const finish = { turn, result: 'completed' };
            if (support) {
                expect(rpc).toHaveBeenLastCalledWith('support_widget', expect.objectContaining({
                    operation: 'finish', payload: expect.objectContaining({ ...finish, revision: 1 }),
                }), undefined);
            } else {
                expect(rpc).toHaveBeenLastCalledWith('widget_finish', expect.objectContaining(finish));
            }
        });

        it('logs only safe validation metadata and settles a rejected reservation at zero', async () => {
            const { app, rpc } = setup();
            const log = vi.spyOn(console, 'error').mockImplementation(() => {});
            rpc.mockResolvedValueOnce({
                ...reservation(support, { ...publishedSettings, monthlyUsd: 'private-value', secretKey: 'credential' }),
                history: [{ role: 'user', content: 'private-message' }, { role: 'user', content: null }],
            });
            const wire = await send(app);
            expect(wire).toMatch(/^HTTP\/1.1 503/);
            expect(wire).not.toContain('event: ready');
            expect(log).toHaveBeenCalledTimes(1);
            expect(log).toHaveBeenCalledWith('Invalid widget reservation', {
                requestId: /X-Request-ID: ([^\r]+)/i.exec(wire)?.[1],
                issues: expect.arrayContaining([
                    { path: 'settings.monthlyUsd', code: 'invalid_type' },
                    { path: 'settings', code: 'unrecognized_keys' },
                    { path: 'history.1.content', code: 'invalid_type' },
                ]),
            });
            expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-value|secretKey|credential|private-message|Protected instructions/);
            expect(rpc).toHaveBeenCalledTimes(2);
            expect(rpc).toHaveBeenLastCalledWith('ai_finish_unpublished', {
                tenant: scope.tenant, bot: scope.bot, thread: scope.session, turn,
                usage: expect.objectContaining({ inputTokens: 0, outputTokens: 0, singleAttempt: true, estimatedUsd: 0 }),
            });
        });

        it.each(['Tell me about ToolzStation', 'کمپنی کے بارے میں بتائیں', 'Company ke bare mein batao'])(
            'retrieves published facts and settles a grounded answer for %s', async message => {
                const env = productionEnv(support);
                const calls: string[] = [];
                const fetch = vi.fn(async (url: string, init: RequestInit) => {
                    const name = url.split('/').at(-1)!;
                    const body = JSON.parse(String(init.body));
                    calls.push(name);
                    if (name === 'widget_submit') return Response.json(reservation(support, publishedSettings));
                    if (name === 'widget_hybrid_search') return Response.json(body.query_vector === null ? true :
                        [{ documentId: turn, title: 'Company profile', text: 'Approved fixture', url: origin }]);
                    if (name === 'widget_reserve') return Response.json(turn);
                    if (name === 'support_widget') return Response.json(body.operation === 'guard' ? { active: true } : { accepted: true });
                    return Response.json(null);
                });
                vi.stubGlobal('fetch', fetch);
                const provider = vi.fn(async function* () {
                    yield { type: 'delta' as const, text: 'Grounded reply [1]' };
                    yield { type: 'done' as const, usage: { input_tokens: 20, output_tokens: 5 }, limited: false };
                });
                const embed = vi.fn().mockResolvedValue({ vectors: [Array(1536).fill(1)], tokens: 4 });
                const app = createApp(env, undefined, undefined, createProductionWidget(env, provider, embed));
                const wire = await send(app, message);
                expect(wire).toContain('event: done');
                expect(wire).toContain('Company profile');
                expect(wire).not.toContain('Approved fixture');
                expect(embed).toHaveBeenCalledOnce();
                expect(provider).toHaveBeenCalledOnce();
                expect(calls.filter(name => name === 'widget_reserve')).toHaveLength(2);
                expect(calls).toContain('knowledge_embed_finish');
                expect(calls.at(-1)).toBe(support ? 'support_widget' : 'widget_finish');
            });
        it('exposes the failing retrieval stage without leaking upstream details', async () => {
            const env = productionEnv(support);
            const log = vi.spyOn(console, 'error').mockImplementation(() => {});
            const fetch = vi.fn(async (url: string, init: RequestInit) => {
                if (url.endsWith('widget_submit')) return Response.json(reservation(support, publishedSettings));
                if (url.endsWith('widget_hybrid_search')) return Response.json({ secret: 'raw-private-data' });
                const body = JSON.parse(String(init.body));
                return Response.json(body.operation === 'guard' ? { active: true } : { accepted: true });
            });
            vi.stubGlobal('fetch', fetch);
            const provider = vi.fn();
            const app = createApp(env, undefined, undefined, createProductionWidget(env, provider, vi.fn()));
            const wire = await send(app, 'Tell me about ToolzStation');
            expect(wire).toContain('event: error');
            expect(wire).toContain('"stage":"preflight"');
            expect(wire).toContain('"code":"invalid_response"');
            expect(wire).toContain('"requestId"');
            expect(wire + JSON.stringify(log.mock.calls)).not.toContain('raw-private-data');
            expect(provider).not.toHaveBeenCalled();
            expect(String(fetch.mock.calls.at(-1)?.[1].body)).toContain('"inputTokens":0');
        });
        it('rejects duplicate deliveries before dispatch', async () => {
            const { app, rpc } = setup();
            rpc.mockResolvedValueOnce({ duplicate: true });
            const wire = await send(app);
            expect(wire).toMatch(/^HTTP\/1.1 409/);
            expect(wire).toContain('duplicate_message');
            expect(rpc).toHaveBeenCalledOnce();
        });
        it('returns a quota denial with retry information before dispatch', async () => {
            const retryAt = '2099-01-01T00:00:00Z';
            const reason = 'ai_chat_daily_tokens';
            const detail = JSON.stringify({ retryAt, requestedTokens: 4200, privateText: 'private-value' });
            const fetch = vi.fn().mockResolvedValue(support
                ? Response.json({ limit: true, reason, detail })
                : Response.json({ code: '54000', message: reason, details: detail }, { status: 500 }));
            vi.stubGlobal('fetch', fetch);
            const env = productionEnv(support);
            const provider = vi.fn();
            const app = createApp(env, undefined, undefined, createProductionWidget(env, provider, vi.fn()));
            const wire = await send(app);
            expect(wire).toMatch(/^HTTP\/1.1 429/);
            expect(wire).toMatch(/Retry-After: \d+/i);
            expect(wire).toContain('"code":"ai_chat_daily_tokens"');
            expect(wire).toContain(retryAt);
            expect(wire).not.toContain('private-value');
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(String(fetch.mock.calls[0][0])).toContain('/rpc/widget_submit');
            expect(provider).not.toHaveBeenCalled();
        });
    });

    it('settles an invalid support revision before the provider starts', async () => {
        const { app, rpc, provider } = supportFixture('ai');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        rpc.mockResolvedValueOnce({ ...reservation(true, publishedSettings), revision: 'invalid' });
        expect(await send(app)).toMatch(/^HTTP\/1.1 503/);
        expect(provider).not.toHaveBeenCalled();
        expect(rpc).toHaveBeenLastCalledWith('ai_finish_unpublished', expect.objectContaining({ turn }));
    });

    it('labels production and negotiates the old and current WordPress widget contracts', async () => {
        const { app } = supportFixture('human');
        const legacy = await request(app, 'POST', '/widget/v1/connection', header, { botId: scope.publicId });
        expect(legacy).toContain('"widgetVersion":"0.6.1"');
        expect(legacy).toContain('"runtime":"production"');
        const current = await request(app, 'POST', '/widget/v1/connection', header, { botId: scope.publicId, widgetVersion: WIDGET_VERSION });
        expect(current).toContain('"widgetVersion":"' + WIDGET_VERSION + '"');
    });
    it('isolates renewable session credentials and sends human-mode messages without starting OpenAI', async () => {
        const { app, provider } = supportFixture('human');
        const opened = await request(app, 'POST', '/widget/v1/init', header, { botId: scope.publicId });
        expect(opened).not.toContain('unexpected@example.invalid');
        const resume = /"resume":"([^"]+)"/.exec(opened)?.[1];
        const auth = { ...header, Authorization: 'Bearer ' + resume };
        expect(await request(app, 'GET', '/widget/v1/session', auth)).toMatch(/^HTTP\/1.1 401/);
        const renewed = await request(app, 'POST', '/widget/v1/resume', auth, {});
        const token = /"token":"([^"]+)"/.exec(renewed)?.[1];
        expect(tokens.verify(token!, origin, true)).toEqual(liveScope);
        expect(await request(app, 'POST', '/widget/v1/messages', { ...header, Authorization: 'Bearer ' + token },
            { message: 'Is someone here?' })).toContain('"handling":"human"');
        expect(provider).not.toHaveBeenCalled();
    });
    it('rejects unconsented leads and fences a superseded turn before calling OpenAI', async () => {
        const { app, provider, rpc } = supportFixture('ai', false);
        const auth = { ...header, Authorization: 'Bearer ' + tokens.issue(liveScope) };
        const submission = { requestId: turn, revision: turn, fields: { email: 'visitor@example.invalid' } };
        expect(await request(app, 'POST', '/widget/v1/lead', auth, { ...submission, consent: false })).toMatch(/^HTTP\/1.1 400/);
        expect(rpc).not.toHaveBeenCalled();
        expect(await request(app, 'POST', '/widget/v1/lead', auth, { ...submission, consent: true })).toContain('"saved":true');
        const response = await request(app, 'POST', '/widget/v1/messages', auth, { message: 'Can you explain my options?' });
        expect(response).toContain('"interrupted":true');
        expect(response).not.toContain('event: delta');
        expect(provider).not.toHaveBeenCalled();
        expect(rpc).toHaveBeenLastCalledWith('support_widget', expect.objectContaining({ operation: 'finish',
            payload: expect.objectContaining({ result: 'cancelled', revision: 1 }) }), undefined);
    });
});
