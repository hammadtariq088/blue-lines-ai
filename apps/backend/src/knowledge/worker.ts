import { randomUUID } from 'node:crypto';
import { atStage, diagnose, KnowledgeDiagnostic } from './diagnostics.js';
import { z } from 'zod';
import { chunks, extractFile, hashText, MAX_CHUNKS, normalizeText } from './content.js';
import { crawl, type KnowledgeText } from './crawl.js';
import type { KnowledgeStore, meteredEmbeddings } from './store.js';

const taskSchema = z.object({
    tenant: z.uuid(), site: z.uuid(), actor: z.uuid(), bot: z.uuid(), source: z.uuid(),
    type: z.enum(['url','sitemap','pdf','txt','manual','faq']),
    title: z.string().max(180), location: z.string().nullable(), text: z.string().nullable(),
    path: z.string().nullable(), websiteUrl: z.url(), signatures: z.array(z.string().nullable()),
});
export type WorkerOptions = { size: number; overlap: number; model: string; crawlContact?: string; maxPages: number; pdfCommand?: string; report?: (error: KnowledgeDiagnostic) => void };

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
    job: string, store: Pick<KnowledgeStore, 'rpc' | 'download'>,
    meter: Pick<ReturnType<typeof meteredEmbeddings>, 'embed'>, options: WorkerOptions,
    stop: AbortSignal, fetchSite = crawl,
) {
    const run = randomUUID();
    const cancelled = new AbortController();
    const deadline = AbortSignal.timeout(120_000);
    const signal = AbortSignal.any([stop, cancelled.signal, deadline]);
    const work = (operation: string, payload = {}, withSignal = true) =>
        store.rpc('knowledge_work', { job, run, operation, payload }, withSignal ? signal : undefined);
    let leased = false;
    let checking = false;
    let leaseFailure: KnowledgeDiagnostic | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
        const raw = await atStage('job-claim', () => work('claim'));
        leased = true;
        const parsed = taskSchema.safeParse(raw);
        if (!parsed.success) throw new KnowledgeDiagnostic('job-claim', 'JOB_RESPONSE_INVALID');
        const task = parsed.data;
        heartbeat = setInterval(() => {
            if (checking || signal.aborted) return;
            checking = true;
            void work('check').catch(error => {
                if (!signal.aborted) {
                    leaseFailure = diagnose('job-lease', error);
                    cancelled.abort();
                }
            }).finally(() => { checking = false; });
        }, 2000);
        heartbeat.unref();
        let rawDocuments: KnowledgeText[];
        if (task.type === 'url' || task.type === 'sitemap') {
            const { location } = task;
            const { crawlContact } = options;
            if (!crawlContact) throw new KnowledgeDiagnostic('crawl', 'CRAWL_DISABLED');
            if (!location) throw new KnowledgeDiagnostic('crawl', 'SOURCE_URL_MISSING');
            rawDocuments = await atStage('crawl', () => fetchSite(task.websiteUrl, location, task.type === 'sitemap',
                crawlContact, options.maxPages, signal));
        } else if (task.type === 'pdf' || task.type === 'txt') {
            const { path, type } = task;
            if (path !== `${task.tenant}/${task.site}/${task.source}.${type}`) throw new KnowledgeDiagnostic('attachment', 'ATTACHMENT_SCOPE');
            const file = await atStage('attachment', () => store.download(path, signal));
            rawDocuments = [{ title: task.title, text: await atStage('extract', () => extractFile(file, type, signal, options.pdfCommand)) }];
        } else rawDocuments = [{ title: task.title, text: task.text ?? '' }];

        const plan = await atStage('chunk', async () => indexPlan(rawDocuments, options));
        if (!plan.length) throw new KnowledgeDiagnostic('chunk', 'CHUNK_INVALID');
        if (JSON.stringify(plan.map(row => row.signature).sort()) === JSON.stringify([...task.signatures].sort())) {
            await atStage('persist', () => work('commit', { reuse: true, websiteUrl: task.websiteUrl }));
            return;
        }

        const documents: (Omit<ReturnType<typeof indexPlan>[number], 'parts'> & {
            chunks: { text: string; index: number; vector: number[] }[];
        })[] = [];
        for (const { parts, ...doc } of plan) {
            const vectors: number[][] = [];
            for (let i = 0; i < parts.length; i += 8) {
                signal.throwIfAborted();
                vectors.push(...await atStage('embed', () => meter.embed({ ...task, job, run }, parts.slice(i, i + 8), signal)));
            }
            if (vectors.length !== parts.length) throw new KnowledgeDiagnostic('embed', 'EMBEDDING_RESPONSE');
            documents.push({ ...doc, chunks: parts.map((text, index) => ({ text, index, vector: vectors[index] })) });
        }
        await atStage('persist', () => work('commit', { documents, model: options.model, websiteUrl: task.websiteUrl }));
    } catch (error) {
        const diagnostic = leaseFailure ?? (stop.aborted ? new KnowledgeDiagnostic('job-lease', 'JOB_CANCELLED')
            : deadline.aborted ? new KnowledgeDiagnostic('job-lease', 'JOB_TIMEOUT') : diagnose('job-claim', error));
        if (leased) {
            const quotaDenied = diagnostic.stage === 'quota' && diagnostic.upstream === '54000';
            const reason = quotaDenied ? 'budget' : signal.aborted ? 'timeout' : 'failed';
            await work('fail', { reason }, false).catch(recordError => {
                options.report?.(diagnose('job-failure-record', recordError));
            });
        }
        throw diagnostic;
    } finally {
        if (heartbeat) clearInterval(heartbeat);
    }
}
