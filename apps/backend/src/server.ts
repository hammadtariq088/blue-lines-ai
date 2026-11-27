import { createApp } from './app.js';
import { readEnv } from './env.js';
const env = readEnv();
const server = createApp(env).listen(env.PORT, () => console.info(`Blue Lines AI API listening on port ${env.PORT}`));
for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 10000).unref(); });
