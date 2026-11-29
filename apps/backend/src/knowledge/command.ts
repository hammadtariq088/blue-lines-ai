import { z } from 'zod';
import { readEnv } from '../env.js';
import { createOpenAIClient, embeddingProvider } from '../chat/openai.js';
import { createKnowledgeStore, meteredEmbeddings } from './store.js';
import { processKnowledgeJob } from './worker.js';

async function main() {
    const env = readEnv();
    const [arg, extra] = process.argv.slice(2);
    if (!arg || extra) throw new Error('Pass exactly one queued job UUID or --cleanup');
    const store = createKnowledgeStore(env);
    if (arg === '--cleanup') {
        const paths = z.array(z.string()).max(20).parse(await store.rpc('knowledge_cleanup', { operation: 'list', item: null }));
        for (const path of paths) await store.cleanup(path);
        console.info(`Cleaned up ${paths.length} queued attachments`);
        return;
    }
    if (env.KNOWLEDGE_INGESTION_ENABLED !== 'true') throw new Error('Private knowledge ingestion is disabled');
    const job = z.uuid().parse(arg);
    const model = env.OPENAI_EMBEDDING_MODEL!;
    await store.verifyDimensions();
    const meter = meteredEmbeddings(store, embeddingProvider(createOpenAIClient(env), model), {
        model, budget: env.OPENAI_DAILY_TOKEN_BUDGET!, usdPerMillion: env.OPENAI_EMBEDDING_USD_PER_MILLION!,
    });
    const stop = new AbortController();
    for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => stop.abort());
    await processKnowledgeJob(job, store, meter, {
        model, size: env.KNOWLEDGE_CHUNK_SIZE ?? 1000, overlap: env.KNOWLEDGE_CHUNK_OVERLAP ?? 120,
        crawlContact: env.KNOWLEDGE_CRAWL_ENABLED === 'true' ? env.KNOWLEDGE_CRAWL_CONTACT : undefined,
        maxPages: env.KNOWLEDGE_CRAWL_MAX_PAGES ?? 4, pdfCommand: env.KNOWLEDGE_PDFTOTEXT,
    }, stop.signal);
    console.info('Knowledge job completed');
}

main().catch(() => {
    console.error('Knowledge command failed. Check development enablement, job status, quota, database, and network configuration.');
    process.exitCode = 1;
});
