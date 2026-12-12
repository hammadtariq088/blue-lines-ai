import { z } from 'zod';
import { createKnowledgeStore } from './store.js';
import { prepareKnowledgeWorker, workerShutdown } from './runtime.js';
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
    const stop = workerShutdown();
    const { meter, options } = await prepareKnowledgeWorker(env, store);
    await processKnowledgeJob(arg, store, meter, options, stop);
    console.info('Knowledge job completed');
}

main().catch(error => {
    console.error(formatKnowledgeDiagnostic(error));
    process.exitCode = 1;
});
