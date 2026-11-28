import { createApp } from './app.js';
import { readEnv } from './env.js';
import { createInternalChat } from './chat/routes.js';
import { createOpenAIProvider } from './chat/openai.js';

const env = readEnv();
const privateChat = env.INTERNAL_CHAT_ENABLED === 'true';
const internal = privateChat ? createInternalChat(env, await createOpenAIProvider(env)) : undefined;
const app = createApp(env, undefined, internal);
const ready = () => console.info(`Blue Lines AI API listening on port ${env.PORT}`);
const server = privateChat ? app.listen(env.PORT, '127.0.0.1', ready) : app.listen(env.PORT, ready);
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 10000).unref(); });
}
