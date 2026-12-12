import { randomUUID } from 'node:crypto';
import { atStage, diagnose, isRetryableKnowledgeError, KnowledgeDiagnostic } from './diagnostics.js';
import { z } from 'zod';
import { chunks, extractFile, hashText, MAX_CHUNKS, normalizeText } from './content.js';
import { crawl, type KnowledgeText } from './crawl.js';
import type { KnowledgeStore, meteredEmbeddings } from './store.js';

const taskSchema = z.object({
    job: z.uuid().optional(), tenant: z.uuid(), site: z.uuid(), actor: z.uuid(), bot: z.uuid(), source: z.uuid(),
    type: z.enum(['url','sitemap','pdf','txt','manual','faq']),
    title: z.string().max(180), location: z.string().nullable(), text: z.string().nullable(),
    path: z.string().nullable(), websiteUrl: z.url(), signatures: z.array(z.string().nullable()),
});
export type WorkerOptions = {
    size: number; overlap: number; model: string; crawlContact?: string; maxPages: number; pdfCommand?: string;
    report?: (error: KnowledgeDiagnostic) => void;
    concurrency?: number; leaseSeconds?: number; heartbeatMs?: number; attemptLimit?: number;
};
type ProgressStage = 'crawling' | 'extracting' | 'chunking' | 'embedding' | 'indexing';

export function indexPlan(input: KnowledgeText[], options: WorkerOptions) {
    const seen = new Set<string>();
    let available = MAX_CHUNKS;
    return input.flatMap(doc => {
        const text = normalizeText(doc.text);
        const hash = hashText(text);
        if (!text || seen.has(hash) || available <= 0) return [];
        seen.add(hash);
        const parts = chunks(text, options.size, options.overlap).slice(0, available);
        available -= parts.length;
        // Include presentation and chunk boundaries so unchanged re-indexes can safely reuse vectors.
        const signature = hashText(JSON.stringify([options.model, options.size, options.overlap, hash, parts.length, doc.title, doc.url]));
        return [{ title: doc.title.slice(0, 180), url: doc.url, hash, signature, parts }];
    });
}

export async function processKnowledgeJob(
    job: string | null, store: Pick<KnowledgeStore, 'rpc' | 'download'>,
    meter: Pick<ReturnType<typeof meteredEmbeddings>, 'embed'>, options: WorkerOptions,
    stop: AbortSignal, fetchSite = crawl,
) {
    const run = randomUUID();
    const leaseSeconds = options.leaseSeconds ?? 60;
    const concurrency = options.concurrency ?? 1;
    const cancelled = new AbortController();
    const deadline = AbortSignal.timeout(120_000);
    const signal = AbortSignal.any([stop, cancelled.signal, deadline]);
    const work = (operation: string, payload = {}, withSignal = true) =>
        store.rpc('knowledge_work', { job, run, operation, payload }, withSignal ? signal : undefined);
    const progress = (stage: ProgressStage, counts = {}) => atStage('job-lease', () => work('progress', { stage, ...counts }));
    let leased = false;
    let checking = false;
    let leaseFailure: KnowledgeDiagnostic | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
        signal.throwIfAborted();
        const raw = await atStage('job-claim', () => job
            ? work('claim', { concurrency, leaseSeconds })
            : store.rpc('knowledge_claim_next', {
                run, concurrency, lease_seconds: leaseSeconds, attempt_limit: options.attemptLimit ?? 3,
                crawl: Boolean(options.crawlContact),
            }, signal));
        if (job === null && raw === null) return false;
        if (job === null) job = z.object({ job: z.uuid() }).parse(raw).job;
        leased = true;
        const parsed = taskSchema.safeParse(raw);
        if (!parsed.success || (parsed.data.job && parsed.data.job !== job)) throw new KnowledgeDiagnostic('job-claim', 'JOB_RESPONSE_INVALID');
        const task = parsed.data;
        heartbeat = setInterval(() => {
            if (checking || signal.aborted) return;
            checking = true;
            void work('check', { leaseSeconds }).catch(error => {
                if (!signal.aborted) {
                    leaseFailure = diagnose('job-lease', error);
                    cancelled.abort();
                }
            }).finally(() => { checking = false; });
        }, options.heartbeatMs ?? 5000);
        heartbeat.unref();
        let rawDocuments: KnowledgeText[];
        if (task.type === 'url' || task.type === 'sitemap') {
            const { location } = task;
            const { crawlContact } = options;
            if (!crawlContact) throw new KnowledgeDiagnostic('crawl', 'CRAWL_DISABLED');
            if (!location) throw new KnowledgeDiagnostic('crawl', 'SOURCE_URL_MISSING');
            rawDocuments = await atStage('crawl', () => fetchSite(task.websiteUrl, location, task.type === 'sitemap',
                crawlContact, options.maxPages, signal, undefined, (stage, pagesExtracted) =>
                    progress(stage, { pagesExtracted })));
        } else if (task.type === 'pdf' || task.type === 'txt') {
            const { path, type } = task;
            if (path !== `${task.tenant}/${task.site}/${task.source}.${type}`) throw new KnowledgeDiagnostic('attachment', 'ATTACHMENT_SCOPE');
            const file = await atStage('attachment', () => store.download(path, signal));
            rawDocuments = [{ title: task.title, text: await atStage('extract', () => extractFile(file, type, signal, options.pdfCommand)) }];
        } else rawDocuments = [{ title: task.title, text: task.text ?? '' }];

        await progress('chunking');
        const plan = await atStage('chunk', async () => indexPlan(rawDocuments, options));
        if (!plan.length) throw new KnowledgeDiagnostic('chunk', 'CHUNK_INVALID');
        const chunksPlanned = plan.reduce((total, { parts }) => total + parts.length, 0);
        if (JSON.stringify(plan.map(row => row.signature).sort()) === JSON.stringify([...task.signatures].sort())) {
            await progress('indexing', { chunksPlanned });
            await atStage('persist', () => work('commit', { reuse: true, websiteUrl: task.websiteUrl }));
            return true;
        }

        await progress('embedding', { chunksPlanned });
        const scope = { ...task, job, run };
        const allParts = plan.flatMap(doc => doc.parts);
        const vectors: number[][] = [];
        for (let offset = 0; offset < allParts.length; offset += 8) {
            signal.throwIfAborted();
            const inputs = allParts.slice(offset, offset + 8);
            const embedded = await atStage('embed', () => meter.embed({ ...scope, batch: offset / 8 }, inputs, signal));
            if (embedded.length !== inputs.length) throw new KnowledgeDiagnostic('embed', 'EMBEDDING_RESPONSE');
            vectors.push(...embedded);
            await progress('embedding', { chunksEmbedded: vectors.length });
        }
        let nextVector = 0;
        const documents = plan.map(({ parts, ...doc }) => ({
            ...doc, chunks: parts.map((text, index) => ({ text, index, vector: vectors[nextVector++] })),
        }));
        await progress('indexing');
        await atStage('persist', () => work('commit', { documents, model: options.model, websiteUrl: task.websiteUrl }));
        return true;
    } catch (error) {
        const diagnostic = leaseFailure ?? (stop.aborted ? new KnowledgeDiagnostic('job-lease', 'JOB_CANCELLED')
            : deadline.aborted ? new KnowledgeDiagnostic('job-lease', 'JOB_TIMEOUT') : diagnose('job-claim', error));
        if (heartbeat) clearInterval(heartbeat);
        if (leased && diagnostic.code !== 'JOB_LEASE_LOST') {
            await work('fail', { retryable: isRetryableKnowledgeError(diagnostic), message: diagnostic.message }, false)
                .catch(recordError => {
                    if (diagnose('job-lease', recordError).code !== 'JOB_LEASE_LOST') {
                        options.report?.(diagnose('job-failure-record', recordError));
                    }
                });
        }
        throw diagnostic;
    } finally {
        if (heartbeat) clearInterval(heartbeat);
    }
}
