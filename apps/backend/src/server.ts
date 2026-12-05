import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createDevelopmentWidget, createProductionWidget } from './widget/routes.js';
import { registerBuilder } from './builder/routes.js';
import { createApp } from './app.js';
import { readEnv } from './env.js';
import { runtimeFeatures } from './production.js';
import { databaseReadiness } from './readiness.js';
import { createInternalChat } from './chat/routes.js';
import { createOpenAIClient, createOpenAIProvider, embeddingProvider } from './chat/openai.js';
import { createKnowledgeStore, meteredEmbeddings } from './knowledge/store.js';
import { registerKnowledge } from './knowledge/routes.js';
import { createRetrieval } from './knowledge/retrieve.js';
import { DEFAULT_KNOWLEDGE_MIN_SIMILARITY } from '@blue-lines/shared';

const env = readEnv();
const features = runtimeFeatures(env);
const production = env.NODE_ENV === 'production';
const liveWidget = features.widget && (production || env.WIDGET_DEV_LIVE === 'true');
const openAI = features.testChat || liveWidget ? createOpenAIClient(env) : undefined;
const provider = openAI ? createOpenAIProvider(env, openAI) : undefined;
const model = env.OPENAI_EMBEDDING_MODEL!;
const knowledge = features.knowledge && (!production || features.rag || features.ingestion) ? createKnowledgeStore(env) : undefined;
const embed = features.rag && openAI ? embeddingProvider(openAI, model) : undefined;
let retrieval;
if (embed && knowledge) {
    const meter = meteredEmbeddings(knowledge, embed, {
        model, budget: env.OPENAI_DAILY_TOKEN_BUDGET!, usdPerMillion: env.OPENAI_EMBEDDING_USD_PER_MILLION!,
    });
    retrieval = createRetrieval(knowledge, meter, model, env.KNOWLEDGE_MIN_SIMILARITY ?? DEFAULT_KNOWLEDGE_MIN_SIMILARITY);
}
const internal = features.testChat && provider ? createInternalChat(env, provider, retrieval) : undefined;
let widget;
if (features.widget) {
    if (production) {
        try { await access(resolve(env.WIDGET_ASSET_DIR ?? '../widget/dist', 'widget.js')); }
        catch { throw new Error('Production widget asset unavailable. Build the widget before starting the API.'); }
        widget = createProductionWidget(env, provider!, embed!);
    } else {
        widget = createDevelopmentWidget(env, liveWidget ? provider : undefined, liveWidget ? embed : undefined);
    }
}
const ready = databaseReadiness(env);
let draining = false;
const app = createApp(env, undefined, instance => {
    if (features.builder) registerBuilder(instance, features.testChat);
    internal?.(instance);
    if (features.knowledge) registerKnowledge(instance, knowledge, {
        production, ingestion: features.ingestion, crawl: features.crawl,
    });
}, widget, async () => !draining && await ready() && !draining);

const server = app.listen(env.PORT, production ? '0.0.0.0' : '127.0.0.1', () => {
    console.info(`Blue Lines AI API listening on port ${env.PORT}`);
});
function shutdown() {
    if (draining) return;
    draining = true;
    const deadline = setTimeout(() => {
        server.closeAllConnections();
        // Allow request disconnect handlers to settle reservations before forcing exit.
        setTimeout(() => process.exit(1), 8500).unref();
    }, 40_000).unref();
    server.close(error => {
        clearTimeout(deadline);
        if (error) process.exitCode = 1;
    });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
