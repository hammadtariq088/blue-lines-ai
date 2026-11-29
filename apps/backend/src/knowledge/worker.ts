import { randomUUID } from 'node:crypto';
import { HttpError } from '../http-error.js';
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
export type WorkerOptions = { size: number; overlap: number; model: string; crawlContact?: string; maxPages: number; pdfCommand?: string };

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
    const signal = AbortSignal.any([stop, cancelled.signal, AbortSignal.timeout(120_000)]);
    const work = (operation: string, payload = {}, withSignal = true) =>
        store.rpc('knowledge_work', { job, run, operation, payload }, withSignal ? signal : undefined);
    let leased = false;
    let checking = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
        const raw = await work('claim');
        leased = true;
        const task = taskSchema.parse(raw);
        heartbeat = setInterval(() => {
            if (checking || signal.aborted) return;
            checking = true;
            void work('check').catch(() => cancelled.abort()).finally(() => { checking = false; });
        }, 2000);
        heartbeat.unref();
        let rawDocuments: KnowledgeText[];
        if (task.type === 'url' || task.type === 'sitemap') {
            if (!options.crawlContact || !task.location) throw new Error('Website crawling is disabled');
            rawDocuments = await fetchSite(task.websiteUrl, task.location, task.type === 'sitemap',
                options.crawlContact, options.maxPages, signal);
        } else if (task.type === 'pdf' || task.type === 'txt') {
            if (task.path !== `${task.tenant}/${task.site}/${task.source}.${task.type}`) throw new Error('Invalid attachment scope');
            rawDocuments = [{ title: task.title, text: await extractFile(
                await store.download(task.path, signal), task.type, signal, options.pdfCommand,
            ) }];
        } else rawDocuments = [{ title: task.title, text: task.text ?? '' }];

        const plan = indexPlan(rawDocuments, options);
        if (!plan.length) throw new Error('No usable text was found');
        if (JSON.stringify(plan.map(row => row.signature).sort()) === JSON.stringify([...task.signatures].sort())) {
            await work('commit', { reuse: true, websiteUrl: task.websiteUrl });
            return;
        }

        const documents = [];
        for (const { parts, ...doc } of plan) {
            const vectors: number[][] = [];
            for (let i = 0; i < parts.length; i += 8) {
                signal.throwIfAborted();
                vectors.push(...await meter.embed({ ...task, job, run }, parts.slice(i, i + 8), signal));
            }
            if (vectors.length !== parts.length) throw new Error('Invalid embedding count');
            documents.push({ ...doc, chunks: parts.map((text, index) => ({ text, index, vector: vectors[index] })) });
        }
        await work('commit', { documents, model: options.model, websiteUrl: task.websiteUrl });
    } catch (error) {
        if (leased) {
            const reason = error instanceof HttpError && error.status === 429 ? 'budget' : signal.aborted ? 'timeout' : 'failed';
            await work('fail', { reason }, false).catch(() => {});
        }
        throw error;
    } finally {
        if (heartbeat) clearInterval(heartbeat);
    }
}
