import { createDevelopmentWidget } from './widget/routes.js';
import { registerBuilder } from './builder/routes.js';
import { createApp } from './app.js';
import { readEnv } from './env.js';
import { createInternalChat } from './chat/routes.js';
import { createOpenAIClient, createOpenAIProvider, embeddingProvider } from './chat/openai.js';
import { createKnowledgeStore, meteredEmbeddings } from './knowledge/store.js';
import { registerKnowledge } from './knowledge/routes.js';
import { createRetrieval } from './knowledge/retrieve.js';
import { DEFAULT_KNOWLEDGE_MIN_SIMILARITY } from '@blue-lines/shared';

const env = readEnv();
const privateChat = env.INTERNAL_CHAT_ENABLED === 'true';
const knowledge = env.KNOWLEDGE_ENABLED === 'true' ? createKnowledgeStore(env) : undefined;
const openAI = privateChat ? createOpenAIClient(env) : undefined;
const model = env.OPENAI_EMBEDDING_MODEL!;
let retrieval;
if (knowledge && openAI && env.KNOWLEDGE_RAG_ENABLED === 'true') {
    await knowledge.verifyDimensions();
    const meter = meteredEmbeddings(knowledge, embeddingProvider(openAI, model), {
        model, budget: env.OPENAI_DAILY_TOKEN_BUDGET!, usdPerMillion: env.OPENAI_EMBEDDING_USD_PER_MILLION!,
    });
    retrieval = createRetrieval(knowledge, meter, model, env.KNOWLEDGE_MIN_SIMILARITY ?? DEFAULT_KNOWLEDGE_MIN_SIMILARITY);
}
const provider = openAI ? createOpenAIProvider(env, openAI) : undefined;
const internal = provider ? createInternalChat(env, provider, retrieval) : undefined;
const widget = env.WIDGET_DEV_ENABLED === 'true' ? createDevelopmentWidget(env,
    env.WIDGET_DEV_LIVE === 'true' ? provider : undefined,
    env.WIDGET_DEV_LIVE === 'true' && openAI && retrieval ? embeddingProvider(openAI, model) : undefined,
) : undefined;
const app = createApp(env, undefined, instance => {
    registerBuilder(instance, privateChat);
    internal?.(instance);
    if (knowledge) registerKnowledge(instance, knowledge, {
        ingestion: env.KNOWLEDGE_INGESTION_ENABLED === 'true', crawl: env.KNOWLEDGE_CRAWL_ENABLED === 'true',
    });
}, widget);
const ready = () => console.info(`Blue Lines AI API listening on port ${env.PORT}`);
const server = privateChat || knowledge || widget ? app.listen(env.PORT, '127.0.0.1', ready) : app.listen(env.PORT, ready);
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 10000).unref(); });
}
