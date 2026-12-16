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
const legacy = gunzipSync(await readFile(new URL('../releases/0.6.1/widget.js.gz', import.meta.url)));
const legacyHash = createHash('sha256').update(legacy).digest('base64');
if (legacyHash !== 'sCXj144RwhnHe7tLXsPYhqXpF2ntkypEDcPfTGwbfE4=') throw new Error('Archived widget bytes do not match the published release');
await mkdir(new URL('legacy/', dist), { recursive: true });
await writeFile(new URL('legacy/0.6.1.js', dist), legacy);
await copyFile(new URL('../demo.html', import.meta.url), new URL('index.html', dist));
const bundle = await readFile(new URL('widget.js', dist));
const compressed = gzipSync(bundle);
const hash = createHash('sha256').update(bundle).digest('base64');
await writeFile(new URL('manifest.json', dist), JSON.stringify({ version, file: 'widget.js',
    integrity: 'sha256-' + hash, bytes: bundle.length, gzipBytes: compressed.length }, null, 2) + '\n');
if (compressed.length > 13000) throw new Error('Widget gzip budget exceeded');
console.info(`Widget ${version}: ${bundle.length} bytes minified, ${compressed.length} bytes gzip`);
