import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { z } from 'zod';
import { wooCredentials, wooOrigin } from '@blue-lines/shared';
import { isPublicAddress, resolveWithDeadline } from '../knowledge/crawl.js';

type Credentials = z.infer<typeof wooCredentials>;
type Reply = { body: unknown; pages?: number };
export class WooError extends Error {
    constructor(message: string, readonly retry = false, readonly status = 502, readonly wait = 0) { super(message); }
}
type Transport = (url: URL, address: string, auth: string | undefined, signal: AbortSignal) => Promise<Reply>;

const secureGet: Transport = (url, address, auth, signal) => new Promise((resolve, reject) => {
    const req = request({
        hostname: address, family: 4, servername: url.hostname, port: 443, agent: false, signal,
        method: 'GET', path: url.pathname + url.search, maxHeaderSize: 8192, rejectUnauthorized: true,
        checkServerIdentity: (_host, cert) => checkServerIdentity(url.hostname, cert),
        headers: { Host: url.hostname, Accept: 'application/json', 'Accept-Encoding': 'identity',
            'User-Agent': 'BlueLinesAI-WooCommerce/1.0', ...(auth ? { Authorization: auth } : {}) },
    }, res => {
        const status = res.statusCode ?? 0;
        if (status !== 200) {
            res.destroy();
            const wait = Math.min(900, Math.max(0, Number(res.headers['retry-after']) || 0));
            if (status >= 300 && status < 400) reject(new WooError('Store redirected the API request. Use its canonical HTTPS origin.'));
            else if (status === 401 || status === 403) reject(new WooError('Store rejected access. Check the read-only key, user permissions and security plugins.'));
            else if (status === 404) reject(new WooError('WooCommerce API resource was not found. Check REST permalinks and WooCommerce version.', false, 404));
            else if (status === 400) reject(new WooError('WooCommerce rejected the API parameters.', false, 400));
            else reject(new WooError('Store API temporarily unavailable.', status === 429 || status >= 500, 502, wait));
            return;
        }
        if (!/^application\/json(?:;|$)/i.test(res.headers['content-type'] ?? '') ||
            (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
            res.destroy();
            reject(new WooError('Store API did not return uncompressed JSON.'));
            return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        res.on('data', (chunk: Buffer) => {
            length += chunk.length;
            if (length > 2_000_000) res.destroy(new WooError('Store API response exceeded the size limit.'));
            else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('aborted', () => reject(new WooError('Store interrupted the response.', true)));
        res.on('end', () => {
            try {
                const rawPages = res.headers['x-wp-totalpages'];
                const pages = typeof rawPages === 'string' && /^\d{1,5}$/.test(rawPages) ? Number(rawPages) : undefined;
                resolve({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')), pages });
            } catch { reject(new WooError('Store API returned invalid JSON.')); }
        });
    });
    req.on('error', reject);
    req.end();
});

const publicDns = async (name: string) => (await lookup(name, { family: 4, all: true })).map(row => row.address);

export function wooClient(origin: string, credentials?: Credentials, dns = publicDns, transport = secureGet) {
    const base = new URL(wooOrigin.parse(origin));
    const auth = credentials ? 'Basic ' + Buffer.from(credentials.consumerKey + ':' + credentials.consumerSecret).toString('base64') : undefined;
    return async (route: 'catalog' | 'products' | 'variations' | 'currencies',
        params: Record<string, string>, signal: AbortSignal, parentId?: number) => {
        const paths = { catalog: 'wc/store/v1/products', products: 'wc/v3/products',
            variations: 'wc/v3/products/' + parentId + '/variations', currencies: 'wc/v3/data/currencies/current' };
        if (route === 'variations' && (!Number.isSafeInteger(parentId) || parentId! < 1)) throw new WooError('Invalid product reference.');
        const url = new URL('/wp-json/' + paths[route], base);
        url.search = new URLSearchParams(params).toString();
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
        try {
            const addresses = await resolveWithDeadline(dns, base.hostname, deadline);
            if (!addresses.length || addresses.some(ip => !isPublicAddress(ip))) throw new WooError('Store DNS must resolve only to public IPv4 addresses.');
            return await transport(url, addresses[0], route === 'catalog' ? undefined : auth, deadline);
        } catch (error) {
            if (error instanceof WooError) throw error;
            const code = (error as { code?: string })?.code ?? '';
            if (/CERT|TLS|SELF_SIGNED|VERIFY_LEAF/.test(code)) throw new WooError('Store HTTPS certificate could not be verified.');
            throw new WooError('Unable to reach the store API. Check DNS, HTTPS and firewall settings.', true);
        }
    };
}
export type WooClient = ReturnType<typeof wooClient>;
