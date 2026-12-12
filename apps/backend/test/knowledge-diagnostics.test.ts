import OpenAI from 'openai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { envSchema } from '../src/env.js';
import { embeddingProvider } from '../src/chat/openai.js';
import {
    diagnose, formatKnowledgeDiagnostic, KnowledgeDiagnostic, KnowledgeRpcFailure, readKnowledgeCommandEnv,
} from '../src/knowledge/diagnostics.js';
import { crawl, safeFetcher } from '../src/knowledge/crawl.js';
import { createKnowledgeStore, meteredEmbeddings } from '../src/knowledge/store.js';
import { processKnowledgeJob } from '../src/knowledge/worker.js';

const sentinel = 'fixture-secret-private-document-host-and-token';
const dev = {
    NODE_ENV: 'development', SUPABASE_URL: 'https://fixture.example.invalid', CORS_ORIGINS: 'http://localhost:3000',
    SUPABASE_ANON_KEY: 'fixture-anonymous-key-only', SUPABASE_CHAT_RPC_SERVICE_KEY: 'fixture-rpc-key-only-123',
    KNOWLEDGE_ENABLED: 'true',
};
const id = '11111111-1111-4111-8111-111111111111';
const task = {
    tenant: id, site: id, actor: id, bot: id, source: id, type: 'manual',
    title: 'Fixture', text: 'Fixture body', location: null, path: null,
    websiteUrl: 'https://fixture.example.invalid', signatures: [],
};
const options = { size: 800, overlap: 100, model: 'fixture-model', maxPages: 1 };
const quota = { model: options.model, budget: 10000, usdPerMillion: 1, maxRetries: 0 } as const;
const rpcError = (code: string, message = sentinel) => new KnowledgeRpcFailure(503, 'Knowledge data unavailable', { code, message });
const signal = () => new AbortController().signal;
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('safe development ingestion diagnostics', () => {
    it('identifies invalid environment fields and disabled gates without echoing values', () => {
        expect(() => readKnowledgeCommandEnv(dev, false)).toThrow('KNOWLEDGE_INGESTION_ENABLED');
        expect(readKnowledgeCommandEnv(dev, true).NODE_ENV).toBe('development');
        expect(() => readKnowledgeCommandEnv({ ...dev, KNOWLEDGE_ENABLED: 'false' }, false)).toThrow('KNOWLEDGE_ENABLED');
        expect(() => readKnowledgeCommandEnv({ ...dev, KNOWLEDGE_ENABLED: 'false', NODE_ENV: 'production' }, true)).toThrow('NODE_ENV=development');
        try { readKnowledgeCommandEnv({ ...dev, SUPABASE_URL: sentinel, KNOWLEDGE_INGESTION_ENABLED: 'true' }, false); }
        catch (error) {
            const output = formatKnowledgeDiagnostic(error);
            expect(output).toContain('environment/ENV_INVALID');
            expect(output).toContain('SUPABASE_URL');
            expect(output).toContain('OPENAI_EMBEDDING_USD_PER_MILLION');
            expect(output).not.toContain(sentinel);
            return;
        }
        throw new Error('Expected invalid environment');
    });

    it.each([
        ['job-claim', 'P0002', 'JOB_NOT_FOUND'], ['job-claim', '55P03', 'JOB_NOT_PENDING'],
        ['job-lease', '55P03', 'JOB_LEASE_LOST'], ['database-dimensions', 'PGRST202', 'RPC_SCHEMA'],
        ['persist', '23514', 'INDEX_PERSISTENCE'], ['quota', '54000', 'QUOTA_DENIED'],
    ] as const)('maps %s / %s to %s', (stage, upstream, code) => {
        expect(formatKnowledgeDiagnostic(diagnose(stage, rpcError(upstream)))).toContain(`${stage}/${code} upstream=${upstream}`);
    });

    it('preserves RPC transport and HTTP metadata without leaking response bodies', async () => {
        const store = createKnowledgeStore(envSchema.parse(dev));
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError(sentinel, { cause: { code: 'EAI_AGAIN' } })));
        await expect(store.verifyDimensions()).rejects.toMatchObject({ transport: { code: 'DNS_FAILED', upstream: 'EAI_AGAIN' } });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ message: sentinel }, { status: 401 })));
        await expect(store.verifyDimensions().catch(error => { throw diagnose('database-dimensions', error); }))
            .rejects.toMatchObject({ code: 'RPC_PERMISSION', status: 401 });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(768)));
        await expect(store.verifyDimensions()).rejects.toMatchObject({ code: 'DATABASE_DIMENSIONS' });
    });

    it('classifies DNS, TLS and crawler restrictions without leaking URLs', async () => {
        const host = 'fixture.example.org';
        const url = new URL(`https://${host}/allowed`);
        await expect(safeFetcher(host, 'fixture', async () => {
            throw Object.assign(new Error(sentinel), { code: 'ENOTFOUND' });
        })(url, signal())).rejects.toMatchObject({ code: 'DNS_FAILED', upstream: 'ENOTFOUND' });
        await expect(safeFetcher(host, 'fixture', async () => ['93.184.216.34'], async () => {
            throw Object.assign(new Error(sentinel), { code: 'CERT_HAS_EXPIRED' });
        })(url, signal())).rejects.toMatchObject({ code: 'TLS_FAILED', upstream: 'CERT_HAS_EXPIRED' });
        const transport = vi.fn().mockResolvedValue({ status: 200, type: 'text/plain', body: 'User-agent: *\nDisallow: /allowed' });
        await expect(crawl(url.origin, url.href, false, 'fixture@example.invalid', 1, signal(),
            (name, agent) => safeFetcher(name, agent, async () => ['93.184.216.34'], transport)))
            .rejects.toMatchObject({ code: 'CRAWL_ROBOTS_DENIED' });
        expect(transport).toHaveBeenCalledOnce();
    });

    it('does not call the provider when the budget reservation is denied', async () => {
        const embed = vi.fn();
        const rpc = vi.fn().mockRejectedValue(rpcError('54000'));
        const meter = meteredEmbeddings({ rpc }, embed, quota);
        await expect(meter.embed(task, ['Fixture body'], signal())).rejects.toMatchObject({ stage: 'quota', code: 'QUOTA_DENIED' });
        expect(embed).not.toHaveBeenCalled();
    });

    it.each([
        ['42702', sentinel, 400, 'RPC_SCHEMA', false, ''],
        ['54000', 'knowledge_budget_exhausted', 500, 'QUOTA_DENIED', false, ' requested_tokens=44'],
        ['54000', 'knowledge_chatbot_budget_exhausted', 500, 'QUOTA_CHATBOT_BUDGET', false, ' requested_tokens=44'],
        ['54000', 'knowledge_project_budget_exhausted', 500, 'QUOTA_PROJECT_BUDGET', false, ' requested_tokens=44'],
        ['54000', 'knowledge_both_budgets_exhausted', 500, 'QUOTA_BOTH_BUDGETS', false, ' requested_tokens=44'],
        ['54000', 'knowledge_embedding_rate_exhausted', 500, 'QUOTA_EMBEDDING_RATE', true, ' requested_tokens=44'],
    ] as const)('reports reservation failure %s / %s without requesting embeddings', async (code, message, status, diagnostic, retryable, amount) => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(Response.json(task))
            .mockResolvedValueOnce(Response.json({}))
            .mockResolvedValueOnce(Response.json({}))
            .mockResolvedValueOnce(Response.json({ code, message, details: sentinel, hint: sentinel }, { status }))
            .mockResolvedValueOnce(Response.json({}));
        vi.stubGlobal('fetch', fetch);
        const store = createKnowledgeStore(envSchema.parse(dev));
        const provider = vi.fn();
        const meter = meteredEmbeddings(store, provider, quota);
        const output = await processKnowledgeJob(id, store, meter, options, signal())
            .catch(error => formatKnowledgeDiagnostic(error));

        expect(output).toContain(`[quota/${diagnostic} upstream=${code} http=${status}${amount}]`);
        expect(output).not.toContain(sentinel);
        expect(provider).not.toHaveBeenCalled();
        const requests = fetch.mock.calls.map(([url, init]) => ({
            path: new URL(String(url)).pathname,
            body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        }));
        const run = requests[0]?.body.run;
        expect(run).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
        expect(requests).toEqual([
            { path: '/rest/v1/rpc/knowledge_work', body: { job: id, run, operation: 'claim', payload: { concurrency: 1, leaseSeconds: 60 } } },
            { path: '/rest/v1/rpc/knowledge_work', body: { job: id, run, operation: 'progress', payload: { stage: 'chunking' } } },
            { path: '/rest/v1/rpc/knowledge_work', body: {
                job: id, run, operation: 'progress', payload: { stage: 'embedding', chunksPlanned: 1 },
            } },
            { path: '/rest/v1/rpc/knowledge_reserve_batch', body: {
                tenant: task.tenant, site: task.site, actor: task.actor, bot: task.bot,
                job: id, run, amount: 44, project_limit: quota.budget, batch: 0,
            } },
            { path: '/rest/v1/rpc/knowledge_work', body: {
                job: id, run, operation: 'fail', payload: { retryable, message: expect.any(String) },
            } },
        ]);
    });

    it('makes one SDK attempt on a transient provider error and hides raw details', async () => {
        const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({
            error: { message: sentinel, code: sentinel },
        }, { status: 503 })));
        const sdk = new OpenAI({ apiKey: 'fixture-only', maxRetries: 1, fetch, logLevel: 'off' });
        const provider = embeddingProvider(sdk, 'fixture-model', { maxRetries: 0 });
        await expect(provider(['fixture'], signal()).catch(error => { throw diagnose('embed', error); }))
            .rejects.toMatchObject({ stage: 'embed', code: 'OPENAI_UNAVAILABLE', status: 503 });
        expect(fetch).toHaveBeenCalledOnce();
        const error = new OpenAI.RateLimitError(429, { code: 'insufficient_quota', message: sentinel }, sentinel, new Headers());
        const output = formatKnowledgeDiagnostic(diagnose('embed', error));
        expect(output).toContain('OPENAI_QUOTA upstream=insufficient_quota http=429');
        expect(output).not.toContain(sentinel);
        expect(formatKnowledgeDiagnostic(diagnose('persist', new Error(sentinel)))).not.toContain(sentinel);
    });

    it('preserves a lost lease reason when the underlying operation aborts', async () => {
        vi.useFakeTimers();
        const rpc = vi.fn().mockResolvedValueOnce({ ...task, type: 'url', location: 'https://fixture.example.org' })
            .mockRejectedValueOnce(rpcError('55P03')).mockResolvedValue(null);
        const fetchSite = vi.fn(async (_site, _location, _sitemap, _contact, _max, stop: AbortSignal) => {
            return new Promise<never>((_resolve, reject) => stop.addEventListener('abort', () => reject(stop.reason), { once: true }));
        });
        const run = processKnowledgeJob(id, { rpc, download: vi.fn() }, { embed: vi.fn() },
            { ...options, crawlContact: 'fixture@example.invalid' }, signal(), fetchSite);
        const result = expect(run).rejects.toMatchObject({ stage: 'job-lease', code: 'JOB_LEASE_LOST' });
        await vi.advanceTimersByTimeAsync(5001);
        await result;
    });

    it('reports secondary persistence failures without replacing the primary error', async () => {
        const rpc = vi.fn(async (_name, { operation }) => {
            if (operation === 'claim') return task;
            if (operation === 'commit') throw rpcError('23514');
            if (operation === 'fail') throw rpcError('42501');
            return {};
        });
        const report = vi.fn();
        await expect(processKnowledgeJob(id, { rpc, download: vi.fn() }, { embed: vi.fn().mockResolvedValue([[1]]) },
            { ...options, report }, signal())).rejects.toMatchObject({ stage: 'persist', code: 'INDEX_PERSISTENCE', upstream: '23514' });
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ stage: 'job-failure-record', code: 'JOB_STATUS_WRITE_FAILED' }));
        const usageRpc = vi.fn().mockResolvedValueOnce(id).mockRejectedValueOnce(rpcError('42501'));
        const primary = new KnowledgeDiagnostic('embed', 'EMBEDDING_DIMENSIONS');
        const meter = meteredEmbeddings({ rpc: usageRpc }, vi.fn().mockRejectedValue(primary), { ...quota, report });
        await expect(meter.embed(task, ['Fixture'], signal())).rejects.toBe(primary);
        expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'usage-finalize', code: 'USAGE_FINALIZE_FAILED' }));
    });
});
