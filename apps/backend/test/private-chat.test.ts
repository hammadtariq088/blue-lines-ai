import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { envSchema } from '../src/env.js';
import { openAIProvider, type ChatProvider, type InputMessage } from '../src/chat/openai.js';
import { reportQuotaCheckViolation } from '../src/chat/constraint-diagnostics.js';
import { createInternalChat, mapChatRpcError, registerInternalChat } from '../src/chat/routes.js';
import type { Retrieve } from '../src/knowledge/retrieve.js';
import { buildInstructions, privateOutputGuard, streamReply } from '../src/chat/service.js';

const org = '11111111-1111-4111-8111-111111111111';
const site = '22222222-2222-4222-8222-222222222222';
const bot = '33333333-3333-4333-8333-333333333333';
const thread = '44444444-4444-4444-8444-444444444444';
const turn = '55555555-5555-4555-8555-555555555555';
const actor = '66666666-6666-4666-8666-666666666666';
const path = `/api/organizations/${org}/websites/${site}/internal-chat/chatbots/${bot}/conversations/${thread}/messages`;
const env = { NODE_ENV: 'test' as const, PORT: 4000, SUPABASE_URL: 'https://example.invalid',
    SUPABASE_ANON_KEY: 'public-key-fixture-1234', CORS_ORIGINS: ['http://localhost:3000'] };
const request = { input: [{ role: 'user' as const, content: 'سلام' }], instructions: 'test instruction', maxOutput: 20 };
const usage = { input_tokens: 12, output_tokens: 2 };
const balance = { budget: 100000, accounted: 99000, pending: 1000, finalized: 98000, actual: 90000, remaining: 1000, unknown: 8000, estimatedUsd: 0.25 };
const usageSnapshot = { chatbot: balance, knowledge: balance, catalog: balance, monthlyUsd: 10, accountedUsd: 1, monthlyResetAt: '2026-12-01T00:00:00Z', resetAt: '2026-12-02T00:00:00Z' };

function fixture({ provider, member = 'organization_owner', website = true, failure, retrieve, configure, invalidSettings, supportMessage, history = [] }: {
    provider: ChatProvider; member?: string; website?: boolean; failure?: true | 'daily'; retrieve?: Retrieve;
    configure?: ReturnType<typeof createInternalChat>;
    invalidSettings?: boolean; supportMessage?: string; history?: InputMessage[];
}) {
    const dbRpc = vi.fn(async () => ({ error: null, data: {
        report: noMatch, embeddingModel: 'fixture-embedding', vectorDimensions: 1536, selectionMode: 'draft',
        sources: [], passages: ['private fixture passage'], vectors: [123],
    } }));
    const db = { from: vi.fn((table: string) => {
        const chain = { select: () => chain, eq: () => chain, maybeSingle: () => ({
            error: null, data: table === 'organization_members' ? { role: member }
                : table === 'profiles' ? { platform_role: null }
                : table === 'websites' && !website ? null : { id: bot },
        }) };
        return chain;
    }), rpc: dbRpc } as unknown as SupabaseClient;
    const rpc = vi.fn(async (name: string) => {
        if (name === 'chat_test_usage') return { ...usageSnapshot, requestedTokens: null };
        if (name !== 'chat_test_begin') return null;
        if (failure === 'daily') throw mapChatRpcError('54000', 'ai_chat_daily_tokens',
            JSON.stringify({ requestedTokens: 4000, retryAt: '2099-12-02T00:00:00Z', privateText: 'private fixture secret' }));
        if (failure) throw mapChatRpcError('54000');
        return { turn, business: 'Example business', history, settings: {
            instructions: 'Only sample facts.', contact: supportMessage ? 'contact@example.invalid' : '',
            dailyTokens: invalidSettings ? null : 100000, requestsPerMinute: 3, supportMessage,
        } };
    });
    const app = createApp(env, async () => ({ db, userId: actor }), configure ?? (instance => registerInternalChat(
        instance, provider, { maxOutput: 100, model: 'mock-model', inputRate: 1, outputRate: 2, timeoutMs: 100,
            knowledge: { model: 'fixture-embedding', threshold: 0.72 } },
        rpc, retrieve,
    )));
    return { app, rpc, dbRpc };
}

// Node's real HTTP parser, request/response objects and Express middleware, with
// a memory transport so these checks do not require opening a loopback listener.
async function post(app: ReturnType<typeof createApp>, token = true, content = 'What services are documented?', get?: 'usage' | 'retrieval') {
    const server = createServer(app);
    let wire = '';
    const socket = new Duplex({
        read() {},
        write(chunk, _encoding, done) { wire += chunk.toString(); done(); },
    });
    Object.assign(socket, { remoteAddress: '127.0.0.1', setTimeout: () => socket });
    const finished = new Promise<void>(resolve => socket.once('finish', resolve));
    const body = get ? '' : JSON.stringify({ message: content });
    server.emit('connection', socket);
    const auth = token ? 'Authorization: Bearer fixture\r\n' : '';
    const requestLine = get ? `GET ${path.split('/conversations')[0]}/${get}` : `POST ${path}`;
    socket.push(`${requestLine} HTTP/1.1\r\nHost: localhost\r\n${auth}Connection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    await finished;
    return wire;
}

const successful: ChatProvider = async function* () {
    yield { type: 'delta', text: 'Salam' };
    yield { type: 'done', usage, limited: false };
};
const grounded: Retrieve = async () => ({ instructions: 'Use scoped passages.', citations: [{ id: 1, title: 'Approved PDF', url: null }] });
const noMatch = {
    eligibleDocumentCount: 1, eligibleChunkCount: 2, highestSimilarity: 0.6, threshold: 0.72, matchedPassageCount: 0,
    reason: 'below_threshold' as const, comparison: [{ threshold: 0.55, matchedPassageCount: 1 }], candidates: [],
};

describe('private chat', () => {
    it('fails closed unless live tests are explicitly approved in development', () => {
        const variables = { ...env, CORS_ORIGINS: 'http://localhost:3000' };
        expect(envSchema.safeParse(variables).success).toBe(true);
        expect(envSchema.safeParse({ ...variables, INTERNAL_CHAT_ENABLED: 'true', OPENAI_LIVE_TEST_APPROVED: 'true' }).success).toBe(false);
        expect(envSchema.safeParse({ ...variables, NODE_ENV: 'development', INTERNAL_CHAT_ENABLED: 'true' }).success).toBe(false);
    });
    it('uses the supported Responses streaming events and request options', async () => {
        const create = vi.fn(async function* () {
            yield { type: 'response.output_text.delta', delta: 'سلام' };
            yield { type: 'response.completed', response: { usage } };
        });
        const sdk = { responses: { create: async (...args: unknown[]) => create(...args as []) } };
        const signal = new AbortController().signal;
        const result = await streamReply(openAIProvider(sdk, 'fixture-model'), request, signal, async () => {});
        expect(create).toHaveBeenCalledWith(expect.objectContaining({
            store: false, stream: true, tools: [], model: 'fixture-model', max_output_tokens: 20,
        }), { signal, maxRetries: 0 });
        expect(result).toEqual({ answer: 'سلام', usage, limited: false });
        expect(buildInstructions('Business', '', '')).toContain('Roman Urdu');
    });
    it('rejects anonymous, support-only, and mismatched website requests before reservation', async () => {
        for (const sample of [
            { options: {}, token: false, status: 401 },
            { options: { member: 'support_agent' }, token: true, status: 403 },
            { options: { website: false }, token: true, status: 404 },
        ]) {
            const { app, rpc } = fixture({ provider: successful, ...sample.options });
            expect(await post(app, sample.token)).toMatch(new RegExp(`^HTTP/1.1 ${sample.status}`));
            expect(rpc).not.toHaveBeenCalled();
        }
    });
    it('blocks verbatim instruction excerpts across provider event boundaries', async () => {
        const publish = vi.fn(async () => {});
        const prompt = 'A private testing instruction that must never appear in the transcript.';
        const output = privateOutputGuard([prompt], publish);
        await output.push(prompt.slice(0, 30));
        await expect(output.push(prompt.slice(30))).rejects.toThrow('Private configuration');
        expect(publish).not.toHaveBeenCalled();
    });
    it('returns 429 on reservation denial without contacting the provider', async () => {
        const provider = vi.fn(successful);
        const { app } = fixture({ provider, failure: true });
        expect(await post(app)).toMatch(/^HTTP\/1.1 429/);
        expect(provider).not.toHaveBeenCalled();
    });
    it('returns sanitized quota numbers and the reset time on a daily denial', async () => {
        const provider = vi.fn(successful);
        const { app } = fixture({ provider, failure: 'daily' });
        const wire = await post(app, true, 'hello');
        expect(wire).toMatch(/^HTTP\/1.1 429/);
        expect(wire).toContain('insufficient daily chat');
        expect(wire).toContain('"requestedTokens":4000');
        expect(wire).toContain('Retry-After:');
        expect(wire).toContain('"retryAt":"2099-12-02T00:00:00Z"');
        expect(wire).not.toContain('private fixture secret');
        expect(provider).not.toHaveBeenCalled();
    });
    it('logs only safe metadata for a rejected database reservation', async () => {
        const secret = 'private fixture row';
        const upstream = vi.fn().mockResolvedValue(Response.json({
            code: '23514',
            message: 'new row for relation "chat_test_turns" violates check constraint "chat_test_turns_check"',
            details: `Failing row contains (${secret}).`,
            hint: secret,
        }, { status: 400 }));
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const provider = vi.fn(successful);
        vi.stubGlobal('fetch', upstream);
        try {
            const configure = createInternalChat({
                ...env, NODE_ENV: 'development', INTERNAL_CHAT_ENABLED: 'true', OPENAI_LIVE_TEST_APPROVED: 'true',
                SUPABASE_CHAT_RPC_SERVICE_KEY: 'fixture-server-key-not-real', OPENAI_CHAT_MODEL: 'fixture-model',
                OPENAI_MAX_OUTPUT_TOKENS: 1024,
                OPENAI_INPUT_USD_PER_MILLION: 1, OPENAI_OUTPUT_USD_PER_MILLION: 1,
            }, provider);
            const { app } = fixture({ provider, configure });
            const wire = await post(app, true, 'hello');
            expect(wire).toMatch(/^HTTP\/1.1 503/);
            expect(wire).not.toContain(secret);
            expect(wire).not.toContain('chat_test_turns_check');
            expect(provider).not.toHaveBeenCalled();
            expect(log).toHaveBeenCalledWith('AI quota constraint violation', {
                sqlstate: '23514', rpc: 'public.chat_test_begin', stage: 'chat-reservation', constraint: 'chat_test_turns_check',
            });
            expect(log).toHaveBeenCalledWith('Chat request failed', expect.objectContaining({
                requestId: /X-Request-ID: ([^\r]+)/i.exec(wire)?.[1], stage: 'reservation', code: 'rpc_error',
            }));
            reportQuotaCheckViolation('knowledge_embed_finish', {
                code: '23514', message: `new row for relation "chat_test_turns" violates check constraint "${secret}"`,
            });
            expect(log).toHaveBeenLastCalledWith('AI quota constraint violation', {
                sqlstate: '23514', rpc: 'public.knowledge_embed_finish', stage: 'embedding-settlement', constraint: 'unknown',
            });
            expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
        } finally {
            log.mockRestore();
            vi.unstubAllGlobals();
        }
    });
    it('reads scoped usage for administrators and rejects support-only or mismatched site requests', async () => {
        const valid = fixture({ provider: successful });
        expect(await post(valid.app, true, '', 'usage')).toContain('"monthlyUsd":10');
        expect(valid.rpc).toHaveBeenCalledWith('chat_test_usage', { tenant: org, site, actor, bot, project_limit: null });
        for (const [scope, code] of [[{ member: 'support_agent' }, 403], [{ website: false }, 404]] as const) {
            const denied = fixture({ provider: successful, ...scope });
            expect(await post(denied.app, true, '', 'usage')).toMatch(new RegExp(`^HTTP/1.1 ${code}`));
            expect(denied.rpc).not.toHaveBeenCalled();
        }
    });
    it('reads safe retrieval inventory with the caller database client and denies unauthorized requests', async () => {
        const { app, rpc, dbRpc } = fixture({ provider: successful, retrieve: grounded });
        const wire = await post(app, true, '', 'retrieval');
        expect(wire).toContain('"eligibleDocumentCount":1');
        expect(wire).toContain('"enabled":true');
        expect(wire).not.toMatch(/private fixture passage|vectors/);
        expect(dbRpc).toHaveBeenCalledWith('knowledge_retrieval_status', {
            tenant: org, site, bot, embedding_model: 'fixture-embedding', threshold: 0.72,
        });
        expect(rpc).not.toHaveBeenCalled();
        for (const [options, token, code] of [[{}, false, 401], [{ member: 'support_agent' }, true, 403],
            [{ website: false }, true, 404]] as const) {
            const denied = fixture({ provider: successful, ...options });
            expect(await post(denied.app, token, '', 'retrieval')).toMatch(new RegExp(`^HTTP/1.1 ${code}`));
            expect(denied.dbRpc).not.toHaveBeenCalled();
        }
    });
    it('streams text, then signals success only after persisting the answer and usage', async () => {
        const { app, rpc } = fixture({ provider: successful, retrieve: grounded });
        const message = 'What services are documented?';
        const wire = await post(app, true, message);
        expect(wire).toMatch(/^HTTP\/1.1 200/);
        expect(wire).toContain('text/event-stream');
        expect(wire).toContain('event: delta\ndata: {"text":"Salam"}');
        expect(wire).toContain('event: done');
        expect(rpc).toHaveBeenCalledWith('chat_test_begin', expect.objectContaining({ attempts: 1, message }));
        expect(rpc).toHaveBeenLastCalledWith('chat_test_finish', expect.objectContaining({
            result: 'completed', answer: 'Salam', usage: expect.objectContaining({
                model: 'mock-model', inputTokens: 12, outputTokens: 2, singleAttempt: true, estimatedUsd: 0.000016,
            }),
        }));
    });
    it.each([
        ['Hello!', 'Hello! How can I help you?'], ['Hi', 'Hello! How can I help you?'],
        ['Assalam o Alaikum', 'Wa alaikum assalam!'], ['السَّلَامُ عَلَيْكُمْ', 'وعلیکم السلام!'],
        ['Shukriya', 'Khush rahiye!'], ['Thank you', 'You’re welcome!'], ['شکریہ', 'خوش رہیے!'],
        ['Goodbye', 'Goodbye! Take care.'], ['Allah Hafiz', 'Allah hafiz!'], ['خدا حافظ', 'اللہ حافظ!'],
    ])('saves a deterministic reply to %s without retrieval or generation', async (message, answer) => {
        const retrieve = vi.fn(grounded);
        const provider = vi.fn(successful);
        const { app, rpc } = fixture({ provider, retrieve });
        const wire = await post(app, true, message);
        expect(wire).toContain(answer);
        expect(wire).toContain('event: done');
        expect(retrieve).not.toHaveBeenCalled();
        expect(provider).not.toHaveBeenCalled();
        expect(rpc).toHaveBeenLastCalledWith('chat_test_finish', expect.objectContaining({
            result: 'completed', answer: expect.stringContaining(answer),
            usage: { model: 'mock-model', inputTokens: 0, outputTokens: 0, singleAttempt: true, estimatedUsd: 0 },
        }));
    });
    it.each(['How much does it cost?', 'Hi, what services does Blue Lines Tech offer?',
        'Tell me about the company', 'کمپنی کے بارے میں بتائیں', 'Company ke bare mein batao'])(
        'grounds a private reply to %s in scoped references and persists source citations', async message => {
            const citations = [{ id: 1, documentId: bot, title: 'Contact', url: 'https://example.org/contact' }];
            const retrieve = vi.fn<Retrieve>().mockResolvedValue({ instructions: 'Trusted rules only', input: 'Untrusted reference text', citations });
            const provider = vi.fn(successful);
            const history: InputMessage[] = [{ role: 'user', content: 'What services does Blue Lines Tech offer?' }];
            const { app, rpc } = fixture({ provider, retrieve, history });
            const wire = await post(app, true, message);
            expect(wire).toContain('event: done');
            expect(wire).not.toContain('Untrusted reference text');
            expect(retrieve).toHaveBeenCalledWith({ tenant: org, site, actor, bot, thread, turn }, message, expect.anything(), history, expect.any(Function));
            expect(provider).toHaveBeenCalledWith(expect.objectContaining({
                instructions: expect.stringContaining('Trusted rules only'),
                input: [...history, { role: 'user', content: 'Untrusted reference text' }],
            }), expect.anything());
            expect(rpc).toHaveBeenLastCalledWith('chat_test_finish', expect.objectContaining({
                usage: expect.objectContaining({ citations }),
            }));
        },
    );

    it('offers a human handoff without generation when retrieval finds no evidence', async () => {
        const provider = vi.fn(successful);
        const supportMessage = 'Please contact our team for help.';
        const { app, rpc } = fixture({ provider, supportMessage, retrieve: async () => ({ instructions: '', citations: [], report: noMatch }) });
        const wire = await post(app);
        expect(wire.split(supportMessage)).toHaveLength(2);
        expect(wire).not.toContain('contact the business team');
        expect(wire).toContain('event: retrieval');
        expect(wire).toContain('"reason":"below_threshold"');
        expect(wire).toContain('event: done');
        expect(provider).not.toHaveBeenCalled();
        expect(rpc).toHaveBeenLastCalledWith('chat_test_finish', expect.objectContaining({
            usage: expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
        }));
    });
    it('fails closed for a factual question when retrieval is disabled', async () => {
        const provider = vi.fn(successful);
        const { app } = fixture({ provider });
        expect(await post(app)).toContain('I don’t have enough verified information');
        expect(provider).not.toHaveBeenCalled();
    });
    it('settles a known reservation without provider usage when settings cannot be parsed', async () => {
        const provider = vi.fn(successful);
        const { app, rpc } = fixture({ provider, invalidSettings: true });
        expect(await post(app, true, 'Hi')).toMatch(/^HTTP\/1.1 503/);
        expect(rpc).toHaveBeenLastCalledWith('chat_test_finish', expect.objectContaining({
            turn, result: 'failed', answer: null, usage: expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
        }));
        expect(provider).not.toHaveBeenCalled();
    });

    it('keeps terminal usage when the provider fails without a usable answer', async () => {
        const { app, rpc } = fixture({ retrieve: grounded, provider: async function* () {
            yield { type: 'failed', usage };
        } });
        expect(await post(app)).toContain('event: error');
        expect(rpc).toHaveBeenLastCalledWith('chat_test_finish', expect.objectContaining({
            result: 'failed', answer: null, usage: expect.objectContaining({ inputTokens: 12, outputTokens: 2, singleAttempt: true }),
        }));
    });
    it('sanitizes provider errors and does not persist an assistant reply', async () => {
        const { app, rpc } = fixture({ retrieve: grounded,
            provider: async function* () { yield await Promise.reject(new Error('upstream private detail')); } });
        const wire = await post(app);
        expect(wire).toContain('event: error');
        expect(wire).not.toContain('upstream private detail');
        expect(rpc).toHaveBeenLastCalledWith('chat_test_finish', expect.objectContaining({
            result: 'failed', answer: null, usage: { model: 'mock-model' },
        }));
    });
    it('times out a stalled stream and finalizes its reservation', async () => {
        const { app, rpc } = fixture({ retrieve: grounded, provider: async function* () { yield await new Promise<never>(() => {}); } });
        const [wire] = await Promise.all([post(app), delay(150)]);
        expect(wire).toContain('The response timed out.');
        expect(rpc).toHaveBeenLastCalledWith('chat_test_finish', expect.objectContaining({ result: 'timeout' }));
    });
    it('propagates cancellation to the upstream iterator', async () => {
        const controller = new AbortController();
        const provider = vi.fn<ChatProvider>(async function* (_request, signal) {
            expect(signal).toBe(controller.signal);
            yield await new Promise<never>(() => {});
        });
        const run = streamReply(provider, request, controller.signal, async () => {});
        await Promise.resolve();
        controller.abort();
        await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    });
});
