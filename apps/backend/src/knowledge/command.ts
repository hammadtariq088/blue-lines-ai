import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runtimeFeatures } from '../production.js';
import { z } from 'zod';
import { createOpenAIClient, embeddingProvider } from '../chat/openai.js';
import { createKnowledgeStore, meteredEmbeddings } from './store.js';
import { processKnowledgeJob } from './worker.js';
import { atStage, formatKnowledgeDiagnostic, KnowledgeDiagnostic, readKnowledgeCommandEnv } from './diagnostics.js';

async function main() {
    const args = process.argv.slice(2);
    const production = args[0] === '--production';
    const [arg, extra] = production ? args.slice(1) : args;
    const cleanup = arg === '--cleanup';
    if (!arg || extra !== undefined || (!cleanup && !z.uuid().safeParse(arg).success)) {
        throw new KnowledgeDiagnostic('arguments', 'INVALID_ARGUMENT');
    }
    const env = readKnowledgeCommandEnv(process.env, cleanup, production);
    const store = await atStage('environment', async () => createKnowledgeStore(env));
    if (cleanup) {
        const count = await atStage('cleanup', async () => {
            const paths = z.array(z.string()).max(20).parse(await store.rpc('knowledge_cleanup', { operation: 'list', item: null }));
            for (const path of paths) await store.cleanup(path);
            return paths.length;
        });
        console.info(`Cleaned up ${count} queued attachments`);
        return;
    }
    if (production) {
        await atStage('extract', async () => {
            await promisify(execFile)('/usr/bin/prlimit', [
                '--as=201326592', '--cpu=5', '--', env.KNOWLEDGE_PDFTOTEXT ?? '/usr/bin/pdftotext', '-v',
            ], { timeout: 5000, maxBuffer: 8192, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } });
        });
    }
    const model = env.OPENAI_EMBEDDING_MODEL!;
    await atStage('database-dimensions', () => store.verifyDimensions());
    const report = (error: unknown) => console.error(formatKnowledgeDiagnostic(error, true));
    const retry = { maxRetries: 0 } as const;
    const meter = meteredEmbeddings(store, embeddingProvider(createOpenAIClient(env), model, retry), {
        ...retry, model, budget: env.OPENAI_DAILY_TOKEN_BUDGET!, usdPerMillion: env.OPENAI_EMBEDDING_USD_PER_MILLION!, report,
    });
    const stop = new AbortController();
    for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => stop.abort());
    await processKnowledgeJob(arg, store, meter, {
        model, size: env.KNOWLEDGE_CHUNK_SIZE ?? 1000, overlap: env.KNOWLEDGE_CHUNK_OVERLAP ?? 120,
        crawlContact: runtimeFeatures(env).crawl ? env.KNOWLEDGE_CRAWL_CONTACT : undefined,
        maxPages: env.KNOWLEDGE_CRAWL_MAX_PAGES ?? 4, pdfCommand: env.KNOWLEDGE_PDFTOTEXT, report,
    }, stop.signal);
    console.info('Knowledge job completed');
}

main().catch(error => {
    console.error(formatKnowledgeDiagnostic(error));
    process.exitCode = 1;
});
