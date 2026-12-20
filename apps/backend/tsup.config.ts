import { defineConfig } from 'tsup';
export default defineConfig({
    entry: { server: 'src/server.ts', 'knowledge-job': 'src/knowledge/command.ts', 'knowledge-worker': 'src/knowledge/daemon.ts', 'woocommerce-worker': 'src/woocommerce/worker.ts' },
    format: ['esm'],
    platform: 'node',
    target: 'node22',
    outDir: 'dist',
    clean: true,
    noExternal: ['@blue-lines/shared'],
});
