import { build, transform } from 'esbuild';
import { mkdir, readFile, copyFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const dist = new URL('../dist/', import.meta.url);
await mkdir(dist, { recursive: true });
await build({
    entryPoints: ['src/widget.js'], outfile: 'dist/widget.js', bundle: true,
    format: 'iife', minify: true, target: 'es2022', legalComments: 'none',
    plugins: [{
        name: 'shadow-css',
        setup(builder) {
            builder.onLoad({ filter: /\/style\.css$/ }, async ({ path }) => {
                const { code } = await transform(await readFile(path, 'utf8'), { loader: 'css', minify: true });
                return { contents: code, loader: 'text' };
            });
        },
    }],
});
await mkdir(new URL('legacy/', dist), { recursive: true });
for (const [version, expected] of Object.entries({
    '0.6.1': 'sCXj144RwhnHe7tLXsPYhqXpF2ntkypEDcPfTGwbfE4=',
    '0.7.0': 'G0kQJMyq4nd1Ta2O6+R0qbhjfZQEUd1tmKeukAM1WaQ=',
    '0.8.0': 'QhKaj6S1q88TA+wAf2Xwo9sXx0cslqDYve+J5Ve2TDU=',
})) {
    const legacy = gunzipSync(await readFile(new URL(`../releases/${version}/widget.js.gz`, import.meta.url)));
    if (createHash('sha256').update(legacy).digest('base64') !== expected) throw new Error('Archived widget digest mismatch');
    await writeFile(new URL(`legacy/${version}.js`, dist), legacy);
}
await copyFile(new URL('../demo.html', import.meta.url), new URL('index.html', dist));
const bundle = await readFile(new URL('widget.js', dist));
const compressed = gzipSync(bundle);
const hash = createHash('sha256').update(bundle).digest('base64');
await writeFile(new URL('manifest.json', dist), JSON.stringify({ version, file: 'widget.js',
    integrity: 'sha256-' + hash, bytes: bundle.length, gzipBytes: compressed.length }, null, 2) + '\n');
if (compressed.length > 15000) throw new Error('Widget gzip budget exceeded');
console.info(`Widget ${version}: ${bundle.length} bytes minified, ${compressed.length} bytes gzip`);
