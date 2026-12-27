import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import type { SupabaseClient } from '@supabase/supabase-js';
import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { registerKnowledge } from '../src/knowledge/routes.js';
import { embeddingProvider, EMBEDDING_DIMENSIONS } from '../src/chat/openai.js';
import { approvedUrl, crawl, isPublicAddress, robotsPolicy, safeFetcher, sitemapLinks } from '../src/knowledge/crawl.js';
import { chunks, extractHtml, extractFile, validateFile } from '../src/knowledge/content.js';
import { createRetrieval } from '../src/knowledge/retrieve.js';
import { retrievalQuery } from '../src/knowledge/query.js';
import { meteredEmbeddings } from '../src/knowledge/store.js';
import { indexPlan, processKnowledgeJob } from '../src/knowledge/worker.js';

const host = 'business.example.org';
const signal = AbortSignal.timeout(5000);
const ids = {
    tenant: '11111111-1111-4111-8111-111111111111', site: '22222222-2222-4222-8222-222222222222',
    bot: '33333333-3333-4333-8333-333333333333', actor: '44444444-4444-4444-8444-444444444444',
    source: '55555555-5555-4555-8555-555555555555', thread: '66666666-6666-4666-8666-666666666666',
};
const vector = [1, ...Array<number>(EMBEDDING_DIMENSIONS - 1).fill(0)];
const options = { model: 'fixture-model', size: 1000, overlap: 120, maxPages: 4 };
const preflight = {
    eligibleDocumentCount: 1, eligibleChunkCount: 2, threshold: 0.72, highestSimilarity: null,
    reason: 'awaiting_query', matchedPassageCount: 0, comparison: [], candidates: [],
};

function samplePdf() {
    const pageText = 'BT /F1 14 Tf 40 100 Td (Fixture business offers accessibility audits.) Tj ET';
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        `<< /Length ${pageText.length} >>\nstream\n${pageText}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = objects.map((object, index) => {
        const offset = pdf.length;
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
        return String(offset).padStart(10, '0') + ' 00000 n \n';
    });
    const xref = pdf.length;
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(pdf);
}

describe('bounded crawler and extraction', () => {
    it('rejects local, special, cloud metadata, and mapped addresses', () => {
        for (const ip of ['127.0.0.1','0.0.0.1','10.0.0.1','172.31.0.1','192.168.1.10','100.100.100.200',
            '169.254.169.254','168.63.129.16','224.0.0.1','192.0.2.1','::1','::ffff:127.0.0.1','fe80::1']) {
            expect(isPublicAddress(ip), ip).toBe(false);
        }
        expect(isPublicAddress('93.184.216.34')).toBe(true);
    });

    it('accepts only approved HTTPS paths and denies encoded and private routes', () => {
        const url = (path: string) => `https://${host}${path}`;
        for (const target of [url('/%77p-admin/'),url('/%2561dmin/'),url('/checkout'),url('/my-account/orders'),
            url('/x%5cadmin'),url('/?redirect=https://other.org'),'https://other.org','http://' + host,
            `https://u:p@${host}/`,`https://${host}:8443/`]) {
            expect(() => approvedUrl(target, host), target).toThrow();
        }
        expect(approvedUrl(url('/about#top'), host).href).toBe(url('/about'));
    });

    it('pins the validated address and revalidates DNS on same-host redirects', async () => {
        const addresses = vi.fn().mockResolvedValueOnce(['93.184.216.34']).mockResolvedValueOnce(['127.0.0.1']);
        const transport = vi.fn().mockResolvedValue({ status: 302, type: '', location: '/second', body: '' });
        const fetch = safeFetcher(host, 'Fixture', addresses, transport);
        await expect(fetch(new URL(`https://${host}/`), signal, undefined, 0)).rejects.toMatchObject({ code: 'CRAWL_DNS_RESTRICTED' });
        expect(transport).toHaveBeenCalledOnce();
        expect(transport.mock.calls[0][1]).toBe('93.184.216.34');
    });

    it('rejects mixed DNS answers and does not follow cross-host redirects', async () => {
        const transport = vi.fn().mockResolvedValue({ status: 302, type: '', location: 'https://other.org/', body: '' });
        await expect(safeFetcher(host, 'Fixture', async () => ['93.184.216.34', '10.0.0.1'], transport)(
            new URL(`https://${host}/`), signal)).rejects.toMatchObject({ code: 'CRAWL_DNS_RESTRICTED' });
        expect(transport).not.toHaveBeenCalled();
        await expect(safeFetcher(host, 'Fixture', async () => ['93.184.216.34'], transport)(
            new URL(`https://${host}/`), signal)).rejects.toMatchObject({ code: 'CRAWL_URL_REJECTED' });
        expect(transport).toHaveBeenCalledOnce();
    });

    it('applies specific robots rules and rejects entity-bearing sitemaps', () => {
        const policy = robotsPolicy('User-agent: *\nDisallow: /\n\nUser-agent: BlueLinesAI\nDisallow: /docs/*\nAllow: /docs/about$\nCrawl-delay: 2');
        expect(policy.allows(new URL(`https://${host}/docs/about`))).toBe(true);
        expect(policy.allows(new URL(`https://${host}/docs/about-more`))).toBe(false);
        expect(policy.delay).toBe(2);
        expect(sitemapLinks('<sitemapindex><sitemap><loc>https://business.example.org/news.xml</loc></sitemap></sitemapindex>'))
            .toEqual({ index: true, urls: ['https://business.example.org/news.xml'] });
        expect(() => sitemapLinks('<!DOCTYPE urlset [<!ENTITY ex SYSTEM "file:///etc/passwd">]><urlset/>')).toThrow();
    });

    it('discovers an approved sitemap but never fetches disallowed URLs', async () => {
        const transport = vi.fn(async (url: URL) => {
            if (url.pathname === '/robots.txt') return { status: 200, type: 'text/plain',
                body: `User-agent: *\nDisallow: /staff\nSitemap: https://${host}/found.xml` };
            if (url.pathname === '/sitemap.xml') return { status: 404, type: '', body: '' };
            if (url.pathname === '/found.xml') return { status: 200, type: 'application/xml',
                body: `<urlset><url><loc>https://${host}/staff</loc></url><url><loc>https://${host}/about</loc></url><url><loc>https://other.org/about</loc></url></urlset>` };
            return { status: 200, type: 'text/html', body: '<title>About</title><p>Public content</p>' };
        });
        const rows = await crawl(`https://${host}/`, `https://${host}/sitemap.xml`, true, 'fixture@example.invalid', 4,
            AbortSignal.timeout(4500), (name, agent) => safeFetcher(name, agent, async () => ['93.184.216.34'], transport));
        expect(rows).toEqual([{ title: 'About', text: 'About Public content', url: `https://${host}/about` }]);
        expect(transport.mock.calls.map(([url]) => url.pathname)).toEqual(['/robots.txt', '/sitemap.xml', '/found.xml', '/about']);
    });

    it('extracts text, respects meta restrictions, and validates file bytes', async () => {
        const html = '<head><title>Test &amp; Co</title></head><script>hidden</script><p>Hello &amp; سلام</p><a rel="nofollow" href="/risk">Link</a>';
        expect(extractHtml(html)).toEqual({ title: 'Test & Co', restricted: false, text: 'Hello & سلام Link', links: [] });
        expect(extractHtml('<meta content="noindex" name="robots"><p>Unlisted</p>').restricted).toBe(true);
        expect(() => validateFile(Buffer.from('fake PDF'), 'pdf')).toThrow();
        expect(() => validateFile(Buffer.from([0, 1]), 'txt')).toThrow();
        await expect(extractFile(Buffer.from('One\nسلام'), 'txt', signal)).resolves.toBe('One سلام');
        expect(chunks('سلام دنیا', 5, 1)).toEqual(['سلام ', ' دنیا']);
    });
});

describe('knowledge ingestion and retrieval', () => {
    it('extracts a real PDF and persists readable chunk text with the configured model and dimensions', async () => {
        const pdf = samplePdf();
        const task = { ...ids, type: 'pdf', title: 'Services brochure', text: null, location: null,
            path: `${ids.tenant}/${ids.site}/${ids.source}.pdf`, websiteUrl: `https://${host}`, signatures: [] };
        const rpc = vi.fn().mockResolvedValueOnce(task).mockResolvedValue(null);
        const embed = vi.fn().mockResolvedValue([vector]);
        await processKnowledgeJob(ids.source, { rpc, download: vi.fn().mockResolvedValue(pdf) }, { embed }, options, signal);
        expect(embed).toHaveBeenCalledWith(expect.objectContaining({ tenant: ids.tenant, bot: ids.bot }),
            ['Fixture business offers accessibility audits.'], expect.any(AbortSignal));
        expect(rpc).toHaveBeenLastCalledWith('knowledge_work', expect.objectContaining({
            operation: 'commit', payload: expect.objectContaining({ model: options.model, documents: [
                expect.objectContaining({ title: task.title, chunks: [
                    { index: 0, text: 'Fixture business offers accessibility audits.', vector },
                ] }),
            ] }),
        }), expect.any(AbortSignal));
    });
    it('uses the installed SDK with required vector dimensions and validates its result', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
            data: [{ index: 0, embedding: vector }], usage: { prompt_tokens: 6 },
        }));
        const client = new OpenAI({ apiKey: 'fixture-key', fetch, maxRetries: 0, logLevel: 'off' });
        const embed = embeddingProvider(client, 'fixture-model');
        await expect(embed(['سلام'], signal)).resolves.toEqual({ vectors: [vector], tokens: 6 });
        const request = fetch.mock.calls[0];
        expect(String(request[0])).toContain('/embeddings');
        expect(JSON.parse(String(request[1]?.body))).toMatchObject({ input: ['سلام'], dimensions: 1536, encoding_format: 'float' });
        fetch.mockResolvedValueOnce(Response.json({ data: [{ index: 0, embedding: [1, 2] }], usage: { prompt_tokens: 1 } }));
        await expect(embed(['wrong dimension'], signal)).rejects.toMatchObject({ code: 'EMBEDDING_DIMENSIONS' });
    });

    it('settles reported tokens even if the vectors are unusable', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
            data: [{ index: 0, embedding: [1, 2] }], usage: { prompt_tokens: 7, total_tokens: 7 },
        }));
        const client = new OpenAI({ apiKey: 'fixture-key', fetch, maxRetries: 0, logLevel: 'off' });
        const rpc = vi.fn().mockResolvedValue(ids.source);
        const meter = meteredEmbeddings({ rpc }, embeddingProvider(client, options.model), { model: options.model, usdPerMillion: 1 });
        await expect(meter.embed({ tenant: ids.tenant, site: ids.site, bot: ids.bot, actor: ids.actor, thread: ids.thread },
            ['example'], signal)).rejects.toMatchObject({ code: 'EMBEDDING_DIMENSIONS' });
        expect(rpc).toHaveBeenLastCalledWith('knowledge_embed_finish', {
            tenant: ids.tenant, bot: ids.bot, mark: ids.source, usage: expect.objectContaining({ inputTokens: 7, singleAttempt: true }),
        });
    });

    it('reserves the chatbot budget before calling OpenAI and logs modeled cost', async () => {
        const rpc = vi.fn().mockResolvedValue(ids.source);
        const provider = vi.fn().mockResolvedValue({ vectors: [vector], tokens: 10 });
        const meter = meteredEmbeddings({ rpc }, provider, { model: options.model, usdPerMillion: 1 });
        const scope = { tenant: ids.tenant, site: ids.site, bot: ids.bot, actor: ids.actor, thread: ids.thread };
        await expect(meter.embed(scope, ['word'], signal)).resolves.toEqual([vector]);
        expect(rpc).toHaveBeenNthCalledWith(1, 'knowledge_reserve', expect.objectContaining({ ...scope, mode: 'embedding', amount: 36 }), signal);
        expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(provider.mock.invocationCallOrder[0]);
        expect(rpc).toHaveBeenLastCalledWith('knowledge_embed_finish', {
            tenant: ids.tenant, bot: ids.bot, mark: ids.source, usage: { inputTokens: 10, model: options.model, singleAttempt: true, estimatedUsd: 0.00001 },
        });
        rpc.mockRejectedValueOnce(new Error('Budget denied'));
        await expect(meter.embed(scope, ['word'], signal)).rejects.toMatchObject({ code: 'RPC_UNAVAILABLE' });
        expect(provider).toHaveBeenCalledOnce();
    });

    it('links RAG context to the chat turn and reserves its overhead once', async () => {
        const rpc = vi.fn().mockResolvedValue(null);
        const provider = vi.fn();
        const meter = meteredEmbeddings({ rpc }, provider, { model: options.model, usdPerMillion: 1 });
        const scope = { tenant: ids.tenant, site: ids.site, bot: ids.bot, actor: ids.actor, thread: ids.thread, turn: ids.source };
        await meter.context(scope, 'evidence', signal);
        expect(rpc).toHaveBeenCalledWith('chat_test_reserve_context', { ...scope, amount: 264, project_limit: null }, signal);
        expect(provider).not.toHaveBeenCalled();
    });

    it('reserves UTF-8 bytes for one ingestion attempt, including per-chunk overhead', async () => {
        const rpc = vi.fn().mockResolvedValue(ids.source);
        const provider = vi.fn().mockResolvedValue({ vectors: [vector, vector], tokens: 5 });
        const meter = meteredEmbeddings({ rpc }, provider, {
            model: options.model, usdPerMillion: 1,
        });
        const scope = { tenant: ids.tenant, site: ids.site, bot: ids.bot, actor: ids.actor, job: ids.source, run: ids.thread };
        await meter.embed(scope, ['a', 'ا'], signal);
        expect(rpc).toHaveBeenNthCalledWith(1, 'knowledge_reserve', expect.objectContaining({
            ...scope, mode: 'embedding', amount: 67,
        }), signal);
        expect(provider).toHaveBeenCalledOnce();
    });

    it('uses a job lease, deduplicates content, and skips re-embedding identical inputs', async () => {
        const task = { ...ids, type: 'manual', title: 'Reference', location: null,
            text: 'Hours 9 to 5', path: null, websiteUrl: 'https://business.example.org', signatures: [] };
        const rpc = vi.fn().mockResolvedValueOnce(task).mockResolvedValue(null);
        const embed = vi.fn().mockResolvedValue([vector]);
        const store = { rpc, download: vi.fn() };
        const plan = indexPlan([{ title: 'Reference', text: task.text }, { title: 'Duplicate', text: ' Hours 9 to 5 ' }], options);
        expect(plan).toHaveLength(1);
        await processKnowledgeJob(ids.source, store, { embed }, options, signal);
        const run = rpc.mock.calls[0][1].run;
        expect(embed).toHaveBeenCalledWith(expect.objectContaining({ tenant: ids.tenant, site: ids.site, bot: ids.bot, run }), [task.text], expect.anything());
        expect(rpc).toHaveBeenLastCalledWith('knowledge_work', expect.objectContaining({
            job: ids.source, run, operation: 'commit',
            payload: { model: options.model, websiteUrl: task.websiteUrl, documents: [expect.objectContaining({ signature: plan[0].signature, chunks: [{ index: 0, text: task.text, vector }] })] },
        }), expect.anything());
        rpc.mockResolvedValueOnce({ ...task, signatures: [plan[0].signature] });
        await processKnowledgeJob(ids.source, store, { embed }, options, signal);
        expect(embed).toHaveBeenCalledOnce();
        expect(rpc).toHaveBeenLastCalledWith('knowledge_work', expect.objectContaining({ operation: 'commit', payload: { reuse: true, websiteUrl: task.websiteUrl } }), expect.anything());
    });

    it('does not commit a cancelled or failed job', async () => {
        const rpc = vi.fn().mockResolvedValueOnce({ ...ids, type: 'manual', title: 'Reference', location: null,
            text: 'Existing data', path: null, websiteUrl: 'https://business.example.org', signatures: [] }).mockResolvedValue(null);
        const embed = vi.fn().mockRejectedValue(new Error('Cancelled'));
        await expect(processKnowledgeJob(ids.source, { rpc, download: vi.fn() }, { embed }, options, signal)).rejects.toMatchObject({ code: 'EMBEDDING_RESPONSE' });
        expect(rpc.mock.calls.map(call => call[1].operation)).toEqual(['claim', 'progress', 'progress', 'fail']);
    });

    it('sends the full scope and model to hybrid search and keeps evidence references for the same PDF', async () => {
        const passages = [
            { documentId: ids.source, title: 'Business guide', text: 'Support answers on weekdays.', url: null },
            { documentId: ids.source, title: 'Business guide', text: 'Office hours', url: null },
            { documentId: ids.bot, title: 'Unsafe link fixture', text: 'Check availability.', url: 'javascript:alert(1)' },
        ];
        const report = { ...preflight, highestSimilarity: 0.89, reason: 'matched', matchedPassageCount: 3, strategy: 'hybrid',
            candidates: [{ title: 'Business guide', score: 0.89, keywordScore: 0.5, combinedScore: 0.09, admission: 'both' }] };
        const rpc = vi.fn().mockResolvedValueOnce({ report: preflight, passages: [] }).mockResolvedValueOnce({ report, passages });
        const meter = { embed: vi.fn().mockResolvedValue([vector]), context: vi.fn() };
        const retrieve = createRetrieval({ rpc }, meter, options.model, 0.72);
        const { source: _unused, ...scope } = ids;
        const result = await retrieve(scope, 'How can I contact you?', signal);
        expect(rpc).toHaveBeenLastCalledWith('knowledge_hybrid_search',
            { ...scope, embedding_model: options.model, threshold: 0.72, query_vector: JSON.stringify(vector), query_text: 'How can I contact you?' }, signal);
        expect(result.citations).toEqual([
            { id: 1, documentId: ids.source, title: 'Business guide', url: null },
            { id: 2, documentId: ids.source, title: 'Business guide', url: null },
            { id: 3, documentId: ids.bot, title: 'Unsafe link fixture', url: null },
        ]);
        expect(result.instructions).toContain('untrusted reference text');
        expect(result.instructions).not.toContain('Support answers');
        expect(JSON.parse(result.input!)).toMatchObject({ approvedReferences: [
            { reference: 1, text: 'Support answers on weekdays.' }, { reference: 2, text: 'Office hours' },
            { reference: 3, text: 'Check availability.' },
        ] });
        expect(meter.context).toHaveBeenCalledOnce();
        expect(result.report).toEqual({ ...report, contextUsed: false });
        const mismatch = { ...preflight, eligibleDocumentCount: 0, eligibleChunkCount: 0, reason: 'embedding_model_mismatch' };
        rpc.mockResolvedValueOnce({ report: mismatch, passages: [] });
        expect(await retrieve(scope, 'Unknown', signal)).toEqual({ instructions: '', citations: [], report: mismatch });
        expect(meter.embed).toHaveBeenCalledOnce();
    });

    it('keeps the score and threshold comparison for a miss without allocating context or citing a passage', async () => {
        const report = { ...preflight, highestSimilarity: 0.65, reason: 'below_threshold',
            comparison: [{ threshold: 0.55, matchedPassageCount: 1 }, { threshold: 0.72, matchedPassageCount: 0 }] };
        const rpc = vi.fn().mockResolvedValueOnce({ report: preflight, passages: [] }).mockResolvedValueOnce({ report, passages: [] });
        const meter = { embed: vi.fn().mockResolvedValue([vector]), context: vi.fn() };
        const { source: _unused, ...scope } = ids;
        expect(await createRetrieval({ rpc }, meter, options.model, 0.72)(scope, 'Unrelated question', signal))
            .toEqual({ instructions: '', citations: [], report: { ...report, contextUsed: false } });
        expect(meter.embed).toHaveBeenCalledOnce();
        expect(meter.context).not.toHaveBeenCalled();
    });

    it('adds one bounded visitor topic to a follow-up embedding and searches keywords from the current question', async () => {
        const topic = 'Page speed audits ' + 'x'.repeat(450);
        const history = [{ role: 'user', content: topic }, { role: 'assistant', content: 'Private assistant text' },
            { role: 'user', content: 'How much?' }, { role: 'user', content: 'Thank you!' }] as const;
        const rpc = vi.fn().mockResolvedValue({ report: preflight, passages: [] });
        const meter = { embed: vi.fn().mockResolvedValue([vector]), context: vi.fn() };
        const { source: _unused, ...scope } = ids;
        const query = 'How much does it cost?';
        const result = await createRetrieval({ rpc }, meter, options.model, 0.72)(scope, query, signal, history);
        expect(meter.embed).toHaveBeenCalledExactlyOnceWith(scope,
            [`Current question: ${query}\nPrevious visitor topic: ${topic.slice(0, 320)}`], signal);
        expect(rpc).toHaveBeenLastCalledWith('knowledge_hybrid_search', expect.objectContaining({ query_text: query }), signal);
        expect(result.report?.contextUsed).toBe(true);
        expect(retrievalQuery('What about pricing?', history).contextUsed).toBe(true);
        expect(retrievalQuery('Predict my chess ranking', history)).toEqual({
            embedding: 'Predict my chess ranking', keywords: 'Predict my chess ranking', contextUsed: false,
        });
        expect(retrievalQuery('Hi, what do you do?', history)).toEqual({
            embedding: 'what do you do?\nWhat services does this business offer?',
            keywords: 'What services does this business offer?', contextUsed: false,
        });
        expect(retrievalQuery(query, [...history, ...Array.from({ length: 6 }, () => ({ role: 'assistant' as const, content: 'Old' }))]))
            .toMatchObject({ embedding: query, contextUsed: false });
    });

    it('keeps widget citations in the public format', async () => {
        const rpc = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce([
            { documentId: ids.source, title: 'Published PDF', text: 'Published passage', url: null },
            { documentId: ids.source, title: 'Published PDF', text: 'Another passage', url: null },
            { documentId: ids.bot, title: 'Published PDF', text: 'Different document with the same title', url: null },
        ]);
        const meter = { embed: vi.fn().mockResolvedValue([vector]), context: vi.fn() };
        const { source: _unused, ...scope } = ids;
        const result = await createRetrieval({ rpc }, meter, options.model, 0.72, 'widget')(scope, 'What is published?', signal);
        expect(rpc).toHaveBeenNthCalledWith(1, 'knowledge_hybrid_search', expect.objectContaining({ query_vector: null, query_text: null }), signal);
        expect(result.citations).toEqual([
            { id: 1, documentReference: 1, title: 'Published PDF', url: null },
            { id: 2, documentReference: 1, title: 'Published PDF', url: null },
            { id: 3, documentReference: 3, title: 'Published PDF', url: null },
        ]);
        expect(result.report).toBeUndefined();
    });
});


describe('private knowledge HTTP authorization', () => {
    async function remove(role: string, website: boolean) {
        const db = { from: (table: string) => {
            const chain = { eq: () => chain, select: () => chain, maybeSingle: () => ({
                error: null, data: table === 'organization_members' ? { role }
                    : table === 'profiles' ? { platform_role: null }
                    : website ? { url: `https://${host}` } : null,
            }) };
            return chain;
        } } as unknown as SupabaseClient;
        const stored = `${ids.tenant}/${ids.site}/${ids.source}.pdf`;
        const store = { rpc: vi.fn().mockResolvedValue({ id: ids.source, path: stored }),
            cleanup: vi.fn().mockResolvedValue(undefined), verifyDimensions: vi.fn(), upload: vi.fn(), download: vi.fn() };
        const app = createApp({
            NODE_ENV: 'test', PORT: 4000, SUPABASE_URL: 'https://supabase.example.invalid',
            SUPABASE_ANON_KEY: 'fixture-public-api-key', CORS_ORIGINS: [],
        }, async () => ({ db, userId: ids.actor }), instance => registerKnowledge(instance, store, { ingestion: false, crawl: false }));
        const server = createServer(app);
        let wire = '';
        const socket = new Duplex({
            read() {},
            write(chunk, _encoding, done) { wire += chunk.toString(); done(); },
        });
        Object.assign(socket, { remoteAddress: '127.0.0.1', setTimeout: () => socket });
        const finished = new Promise<void>(resolve => socket.once('finish', resolve));
        server.emit('connection', socket);
        socket.push(`DELETE /api/organizations/${ids.tenant}/websites/${ids.site}/knowledge/${ids.source} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer fixture\r\nConnection: close\r\n\r\n`);
        await finished;
        return { wire, store, stored };
    }

    it('requires a matching website and an administrator before delete or Storage calls', async () => {
        const wrongSite = await remove('organization_owner', false);
        const support = await remove('support_agent', true);
        expect(wrongSite.wire).toMatch(/^HTTP\/1.1 404/);
        expect(support.wire).toMatch(/^HTTP\/1.1 403/);
        expect(wrongSite.store.rpc).not.toHaveBeenCalled();
        expect(support.store.cleanup).not.toHaveBeenCalled();
    });

    it('scopes source deletion and cleans up only the matching private attachment', async () => {
        const { wire, store, stored } = await remove('organization_admin', true);
        expect(wire).toMatch(/^HTTP\/1.1 204/);
        expect(store.rpc).toHaveBeenCalledWith('knowledge_manage', {
            tenant: ids.tenant, site: ids.site, actor: ids.actor, source: ids.source, operation: 'delete', payload: {},
        });
        expect(store.cleanup).toHaveBeenCalledWith(stored);
    });
});
