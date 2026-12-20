import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { atStage, KnowledgeDiagnostic } from './diagnostics.js';
import { decodeEntities, extractHtml } from './content.js';

// All connections are IPv4 and explicitly pinned to a DNS answer.
export function isPublicAddress(ip: string) {
    if (isIP(ip) !== 4) return false;
    const parts = ip.split('.').map(Number);
    const [a, b, c] = parts;
    // Reject IANA special-use blocks, including shared carrier space and
    // cloud metadata networks. Only globally routable unicast is permitted.
    return a > 0 && a < 224 && !(
        a === 10 || a === 127 || ip === '168.63.129.16' ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113)
    );
}

const denied = /(^|\/)(?:\.[^/]*|wp-admin|wp-json|wp-login(?:\.php)?|wp-content|wp-includes|xmlrpc\.php|admin(?:istrator)?|checkout|cart|basket|account|my-account|login|log-in|signin|sign-in|register|private|members?|orders?|profile|settings|auth|api|dashboard|customer|secure|mi-cuenta|mon-compte|mein-konto|payment|password|logout|log-out)(?:[/.;_ -]|$)/i;

export function approvedUrl(raw: string, host: string, base?: URL) {
    let url: URL;
    try { url = new URL(raw, base); }
    catch { throw new KnowledgeDiagnostic('crawl', 'CRAWL_URL_REJECTED'); }
    if (url.protocol !== 'https:' || url.hostname !== host || url.username || url.password || url.port ||
        url.hostname.length > 253 || isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.') ||
        /\.(?:localhost|local|internal|test|example|invalid|onion)$/i.test(url.hostname) || url.search || url.href.length > 1800) {
        throw new KnowledgeDiagnostic('crawl', 'CRAWL_URL_REJECTED');
    }
    let path: string;
    try { path = decodeURIComponent(url.pathname).normalize('NFKC'); }
    catch { throw new KnowledgeDiagnostic('crawl', 'CRAWL_PATH_RESTRICTED'); }
    // eslint-disable-next-line no-control-regex -- Reject path delimiters and control characters after decoding.
    if (/[\\%\u0000-\u001f\u007f]/.test(path) || denied.test(path) || /(?:^|\/)(?:\.\.?)(?:\/|$)/.test(path)) {
        throw new KnowledgeDiagnostic('crawl', 'CRAWL_PATH_RESTRICTED');
    }
    url.hash = '';
    return url;
}

type FetchResult = { status: number; type: string; location?: string; robots?: string; body: string };
export type CrawlTransport = (url: URL, address: string, agent: string, signal: AbortSignal) => Promise<FetchResult>;
type ResolveAddress = (host: string) => Promise<string[]>;

const pinnedFetch: CrawlTransport = (url, address, agent, signal) => new Promise((resolve, reject) => {
    const abort = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const req = request({
        hostname: address, family: 4, servername: url.hostname, port: 443, agent: false,
        path: url.pathname, method: 'GET', signal: abort, maxHeaderSize: 8192,
        checkServerIdentity: (_server, cert) => checkServerIdentity(url.hostname, cert),
        headers: { Host: url.hostname, 'User-Agent': agent, Accept: 'text/html,application/xml,text/plain', 'Accept-Encoding': 'identity' },
    }, res => {
        const status = res.statusCode ?? 0;
        const type = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        const location = res.headers.location;
        const robots = Array.isArray(res.headers['x-robots-tag']) ? res.headers['x-robots-tag'].join(',') : res.headers['x-robots-tag'];
        if (status >= 300 && status < 400 || status >= 400) {
            res.destroy();
            resolve({ status, type, location, robots, body: '' });
            return;
        }
        const contentLength = Number(res.headers['content-length'] ?? 0);
        if (contentLength > 512_000 || (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
            res.destroy();
            reject(new KnowledgeDiagnostic('crawl', 'CRAWL_RESPONSE_UNSUPPORTED', undefined, status));
            return;
        }
        const buffers: Buffer[] = [];
        let length = 0;
        res.on('data', (chunk: Buffer) => {
            length += chunk.length;
            if (length > 512_000) {
                res.destroy(new KnowledgeDiagnostic('crawl', 'CRAWL_RESPONSE_UNSUPPORTED'));
                return;
            }
            buffers.push(chunk);
        });
        res.on('error', error => reject(abort.aborted ? abort.reason : error));
        res.on('aborted', () => reject(abort.aborted ? abort.reason : new KnowledgeDiagnostic('crawl', 'HTTPS_FAILED')));
        res.on('end', () => resolve({ status, type, location, robots, body: Buffer.concat(buffers).toString('utf8') }));
    });
    req.on('error', error => reject(abort.aborted ? abort.reason : error));
    req.end();
});

export async function resolveWithDeadline(resolve: ResolveAddress, host: string, signal: AbortSignal) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    deadline.throwIfAborted();
    return new Promise<string[]>((done, fail) => {
        const abort = () => fail(deadline.reason);
        deadline.addEventListener('abort', abort, { once: true });
        Promise.resolve().then(() => resolve(host)).then(done, fail)
            .finally(() => deadline.removeEventListener('abort', abort));
    });
}

export function safeFetcher(host: string, agent: string,
    resolveAddress: ResolveAddress = async name => (await lookup(name, { family: 4, all: true })).map(row => row.address),
    transport = pinnedFetch,
) {
    return async (seed: URL, signal: AbortSignal, allow: (url: URL) => boolean = () => true, redirectDelay = 750) => {
        let url = approvedUrl(seed.href, host);
        for (let redirects = 0; redirects <= 3; redirects++) {
            signal.throwIfAborted();
            if (redirects > 0) await delay(redirectDelay, undefined, { signal });
            if (!allow(url)) throw new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_DENIED');
            let addresses: string[];
            try { addresses = await atStage('crawl', () => resolveWithDeadline(resolveAddress, host, signal)); }
            catch (error) {
                if (error instanceof KnowledgeDiagnostic && error.code === 'HTTPS_FAILED' && !signal.aborted) {
                    throw new KnowledgeDiagnostic('crawl', 'DNS_FAILED');
                }
                throw error;
            }
            signal.throwIfAborted();
            if (!addresses.length || addresses.some(address => !isPublicAddress(address))) throw new KnowledgeDiagnostic('crawl', 'CRAWL_DNS_RESTRICTED');
            const result = await atStage('crawl', () => transport(url, addresses[0], agent, signal));
            if (![301, 302, 303, 307, 308].includes(result.status)) return { ...result, url };
            if (!result.location) throw new KnowledgeDiagnostic('crawl', 'CRAWL_REDIRECT');
            url = approvedUrl(result.location, host, url);
        }
        throw new KnowledgeDiagnostic('crawl', 'CRAWL_REDIRECT');
    };
}

function matchesRobotsPath(pattern: string, path: string) {
    const anchored = pattern.endsWith('$');
    const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
    if (!path.startsWith(parts[0])) return false;
    if (parts.length === 1) return !anchored || path === parts[0];
    let offset = parts[0].length;
    for (let i = 1; i < parts.length; i++) {
        const last = i === parts.length - 1;
        const at = anchored && last
            ? (path.endsWith(parts[i]) ? path.length - parts[i].length : -1)
            : path.indexOf(parts[i], offset);
        if (at < offset) return false;
        offset = at + parts[i].length;
    }
    return true;
}

export function robotsPolicy(text: string, bot = 'bluelinesai') {
    const groups: { agents: string[]; rules: { pattern: string; allow: boolean }[]; delay: number }[] = [];
    const sitemaps: string[] = [];
    let group: typeof groups[number] | undefined;
    let sawRule = false;
    for (const line of text.slice(0, 150_000).split(/\r?\n/)) {
        const entry = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line.split('#')[0]);
        if (!entry) continue;
        const [, rawKey, value] = entry;
        const key = rawKey.toLowerCase();
        if (key === 'sitemap') { if (value && sitemaps.length < 4) sitemaps.push(value); continue; }
        if (key === 'user-agent') {
            if (!group || sawRule) { group = { agents: [], rules: [], delay: 0 }; groups.push(group); sawRule = false; }
            group.agents.push(value.toLowerCase());
        } else if (group && (key === 'allow' || key === 'disallow' || key === 'crawl-delay')) {
            sawRule = true;
            if (key === 'crawl-delay') group.delay = Math.max(group.delay, Number(value) || 0);
            else if (value) group.rules.push({ pattern: value, allow: key === 'allow' });
        }
    }
    const exact = groups.filter(row => row.agents.includes(bot));
    const selected = exact.length ? exact : groups.filter(row => row.agents.includes('*'));
    const candidateRules = selected.flatMap(row => row.rules).filter(row => row.pattern.startsWith('/'));
    if (candidateRules.length > 512 || candidateRules.some(row => row.pattern.length > 512)) {
        throw new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_LIMIT');
    }
    const rules = candidateRules.map(row => ({ ...row, specificity: row.pattern.replace(/[*$]/g, '').length }));
    return {
        sitemaps,
        delay: Math.max(0, ...selected.map(row => row.delay)),
        allows(url: URL) {
            const raw = url.pathname;
            const decoded = decodeURIComponent(raw);
            const match = rules.filter(row => matchesRobotsPath(row.pattern, raw) || matchesRobotsPath(row.pattern, decoded))
                .sort((a, b) => b.specificity - a.specificity || Number(b.allow) - Number(a.allow))[0];
            return !match || match.allow;
        },
    };
}

export function sitemapLinks(xml: string) {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || !/<(?:sitemapindex|urlset)\b/i.test(xml)) throw new KnowledgeDiagnostic('crawl', 'CRAWL_SITEMAP_UNSUPPORTED');
    return {
        index: /<sitemapindex\b/i.test(xml),
        urls: [...xml.matchAll(/<loc\b[^>]*>([^<]{1,1800})<\/loc\s*>/gi)].slice(0, 75).map(match => decodeEntities(match[1].trim())),
    };
}

export type KnowledgeText = { title: string; text: string; url?: string };

export async function crawl(
    websiteUrl: string, location: string, sitemap: boolean, contact: string, maxPages: number, signal: AbortSignal,
    fetchFactory = safeFetcher,
    report?: (stage: 'crawling' | 'extracting', pagesExtracted: number) => Promise<unknown>,
): Promise<KnowledgeText[]> {
    const host = new URL(websiteUrl).hostname;
    const start = approvedUrl(location, host);
    const fetch = fetchFactory(host, `BlueLinesAI/1.0 (+mailto:${contact})`);
    const robotsUrl = approvedUrl(`https://${host}/robots.txt`, host);
    const robots = await fetch(robotsUrl, signal);
    if (robots.status !== 404 && (robots.status !== 200 || !['text/plain', ''].includes(robots.type) || robots.body.length > 150_000)) {
        throw new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_UNVERIFIED', undefined, robots.status);
    }
    const policy = robotsPolicy(robots.status === 404 ? '' : robots.body);
    if (policy.delay > 5) throw new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_LIMIT');
    const wait = Math.max(750, policy.delay * 1000);
    let skipped: KnowledgeDiagnostic | undefined;
    const note = (error: KnowledgeDiagnostic) => { skipped ??= error; };
    function allowedContent(res: FetchResult, mediaTypes: string[]) {
        if (res.status !== 200) note(new KnowledgeDiagnostic('crawl', 'CRAWL_HTTP_STATUS', undefined, res.status));
        else if (!mediaTypes.includes(res.type)) note(new KnowledgeDiagnostic('crawl', 'CRAWL_RESPONSE_UNSUPPORTED'));
        else if (/\b(?:noindex|nofollow|noai|none)\b/i.test(res.robots ?? '')) note(new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_DENIED'));
        else return true;
        return false;
    }
    const documentQueue: URL[] = sitemap ? [] : [start];
    const sitemapQueue: URL[] = sitemap ? [start] : [];
    function enqueue(raw: string, base: URL, queue: URL[]) {
        try {
            const url = approvedUrl(raw, host, base);
            if (!policy.allows(url)) note(new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_DENIED'));
            else if (queue.length < 75) queue.push(url);
        } catch { /* Skip unapproved links. */ }
    }
    if (sitemap) {
        for (const url of policy.sitemaps) enqueue(url, start, sitemapQueue);
        if (sitemapQueue.length === 1) enqueue('/sitemap.xml', start, sitemapQueue);
    }
    const seen = new Set<string>();
    for (let i = 0; sitemapQueue.length && i < 4; i++) {
        const url = sitemapQueue.shift()!;
        if (seen.has(url.href)) continue;
        if (!policy.allows(url)) {
            note(new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_DENIED'));
            continue;
        }
        seen.add(url.href);
        await delay(wait, undefined, { signal });
        const res = await fetch(url, signal, policy.allows, wait);
        if (!allowedContent(res, ['text/xml','application/xml','text/plain'])) continue;
        const result = sitemapLinks(res.body);
        for (const link of result.urls) enqueue(link, res.url, result.index ? sitemapQueue : documentQueue);
    }
    const documents: KnowledgeText[] = [];
    const extractedUrls = new Set<string>();
    for (let i = 0; documentQueue.length && i < maxPages; i++) {
        const url = documentQueue.shift()!;
        if (seen.has(url.href)) continue;
        if (!policy.allows(url)) {
            note(new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_DENIED'));
            continue;
        }
        seen.add(url.href);
        await delay(wait, undefined, { signal });
        await report?.('crawling', extractedUrls.size);
        const res = await fetch(url, signal, policy.allows, wait);
        if (!allowedContent(res, ['text/html'])) continue;
        await report?.('extracting', extractedUrls.size);
        const document = extractHtml(res.body);
        if (document.restricted) {
            note(new KnowledgeDiagnostic('crawl', 'CRAWL_ROBOTS_DENIED'));
            continue;
        }
        if (document.text) {
            documents.push({ title: document.title || res.url.pathname, text: document.text, url: res.url.href });
            extractedUrls.add(res.url.href);
            await report?.('extracting', extractedUrls.size);
        }
        if (!sitemap) for (const link of document.links) enqueue(link, res.url, documentQueue);
    }
    if (!documents.length) throw skipped ?? new KnowledgeDiagnostic('crawl', 'CRAWL_NO_CONTENT');
    return documents;
}
