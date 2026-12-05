import { defineConfig } from 'tsup';
export default defineConfig({
    entry: { server: 'src/server.ts', 'knowledge-job': 'src/knowledge/command.ts' },
    format: ['esm'],
    platform: 'node',
    target: 'node22',
    outDir: 'dist',
    clean: true,
    noExternal: ['@blue-lines/shared'],
});
