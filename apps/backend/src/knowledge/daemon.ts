import { setTimeout as delay } from 'node:timers/promises';
import { formatKnowledgeDiagnostic, readKnowledgeCommandEnv } from './diagnostics.js';
import { prepareKnowledgeWorker, workerShutdown } from './runtime.js';
import { createKnowledgeStore } from './store.js';
import { processKnowledgeJob } from './worker.js';

async function main() {
    const args = process.argv.slice(2);
    const once = args.length === 1 && args[0] === '--once';
    if (args.length && !once) {
        console.error('Usage: node dist/knowledge-worker.js [--once]');
        process.exitCode = 1;
        return;
    }
    if (process.env.PRODUCTION_KNOWLEDGE_WORKER_ENABLED === 'false' || !process.env.PRODUCTION_KNOWLEDGE_WORKER_ENABLED) {
        console.info('Automatic knowledge processing is disabled.');
        return;
    }
    const env = readKnowledgeCommandEnv(process.env, false, true);
    const signal = workerShutdown();
    const store = createKnowledgeStore(env);
    const { meter, options } = await prepareKnowledgeWorker(env, store);
    const pollMs = env.KNOWLEDGE_WORKER_POLL_MS ?? 5000;
    let remaining = env.KNOWLEDGE_WORKER_DRAIN_LIMIT ?? 4;
    console.info(once ? 'Knowledge queue drain started.' : 'Knowledge queue worker started.');

    async function poll() {
        while (!signal.aborted && (!once || remaining > 0)) {
            if (once) remaining--;
            try {
                if (await processKnowledgeJob(null, store, meter, options, signal)) continue;
                if (once) return;
            } catch (error) {
                if (signal.aborted) return;
                console.error(formatKnowledgeDiagnostic(error));
                if (once) process.exitCode = 1;
            }
            if (!once) await delay(pollMs, undefined, { signal }).catch(error => {
                if (!signal.aborted) throw error;
            });
        }
    }

    await Promise.all(Array.from({ length: options.concurrency ?? 1 }, () => poll()));
    console.info(once ? 'Knowledge queue drain finished.' : 'Knowledge queue worker stopped.');
}

main().catch(error => {
    console.error(formatKnowledgeDiagnostic(error));
    process.exitCode = 1;
});
