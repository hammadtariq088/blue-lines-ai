import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createOpenAIClient, embeddingProvider } from '../chat/openai.js';
import type { Env } from '../env.js';
import { runtimeFeatures } from '../production.js';
import { atStage, formatKnowledgeDiagnostic } from './diagnostics.js';
import { type KnowledgeStore, meteredEmbeddings } from './store.js';
import type { WorkerOptions } from './worker.js';

export async function prepareKnowledgeWorker(env: Env, store: KnowledgeStore) {
    if (env.NODE_ENV === 'production') {
        await atStage('extract', async () => {
            await promisify(execFile)('/usr/bin/prlimit', [
                '--as=201326592', '--cpu=5', '--', env.KNOWLEDGE_PDFTOTEXT ?? '/usr/bin/pdftotext', '-v',
            ], { timeout: 5000, maxBuffer: 8192, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } });
        });
    }
    await atStage('database-dimensions', () => store.verifyDimensions());
    const model = env.OPENAI_EMBEDDING_MODEL!;
    const report = (error: unknown) => console.error(formatKnowledgeDiagnostic(error, true));
    const retry = { maxRetries: 0 } as const;
    const meter = meteredEmbeddings(store, embeddingProvider(createOpenAIClient(env), model, retry), {
        ...retry, model, budget: env.OPENAI_DAILY_TOKEN_BUDGET!, usdPerMillion: env.OPENAI_EMBEDDING_USD_PER_MILLION!, report,
    });
    const options: WorkerOptions = {
        model, size: env.KNOWLEDGE_CHUNK_SIZE ?? 1000, overlap: env.KNOWLEDGE_CHUNK_OVERLAP ?? 120,
        crawlContact: runtimeFeatures(env).crawl ? env.KNOWLEDGE_CRAWL_CONTACT : undefined,
        maxPages: env.KNOWLEDGE_CRAWL_MAX_PAGES ?? 4, pdfCommand: env.KNOWLEDGE_PDFTOTEXT, report,
        concurrency: env.KNOWLEDGE_WORKER_CONCURRENCY ?? 1, leaseSeconds: env.KNOWLEDGE_WORKER_LEASE_SECONDS ?? 60,
        heartbeatMs: env.KNOWLEDGE_WORKER_HEARTBEAT_MS ?? 5000, attemptLimit: env.KNOWLEDGE_WORKER_MAX_ATTEMPTS ?? 3,
    };
    return { meter, options };
}

export function workerShutdown() {
    const controller = new AbortController();
    for (const name of ['SIGTERM', 'SIGINT'] as const) process.on(name, () => controller.abort());
    return controller.signal;
}
