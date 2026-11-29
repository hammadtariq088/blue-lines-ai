import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_TEXT_LENGTH = 30_000;
export const MAX_CHUNKS = 48;
// eslint-disable-next-line no-control-regex -- Strip non-printing input characters before indexing.
export const normalizeText = (text: string) => text.normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
export const hashText = (text: string) => createHash('sha256').update(text).digest('hex');

export function chunks(text: string, size: number, overlap: number) {
    if (!Number.isInteger(size) || !Number.isInteger(overlap) || size <= overlap || overlap < 0) throw new Error('Invalid chunk settings');
    const points = Array.from(normalizeText(text));
    const result: string[] = [];
    for (let i = 0; i < points.length && result.length < MAX_CHUNKS; i += size - overlap) {
        const chunk = points.slice(i, i + size).join('');
        if (chunk) result.push(chunk);
        if (i + size >= points.length) break;
    }
    return result;
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(text: string) {
    return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (original, code: string) => {
        if (!code.startsWith('#')) return entities[code.toLowerCase()] ?? original;
        const value = code[1]?.toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
        return value > 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff) ? String.fromCodePoint(value) : ' ';
    });
}

export function extractHtml(html: string) {
    const title = normalizeText(decodeEntities(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1] ?? '')).slice(0, 180);
    const cleaned = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
        .replace(/<(script|style|template|noscript|svg|header|footer|nav|form|iframe|head)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ');
    const tags = /<[^<>]{1,4096}>/g;
    const restricted = Array.from(html.matchAll(tags), match => match[0]).some(tag =>
        /^<meta\b/i.test(tag) && /\b(?:robots|googlebot|bingbot|bluelinesai)\b/i.test(tag)
            && /\b(?:noindex|nofollow|noai|none)\b/i.test(tag));
    const links: string[] = [];
    for (const [tag] of cleaned.matchAll(tags)) {
        if (!/^<a\b/i.test(tag) || /\brel\s*=\s*(?:["'][^"']*\bnofollow\b|nofollow\b)/i.test(tag)) continue;
        const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
        if (href) links.push(decodeEntities(href[1] ?? href[2] ?? href[3]));
        if (links.length >= 60) break;
    }
    return { title, links, restricted, text: normalizeText(decodeEntities(cleaned.replace(tags, ' '))).slice(0, MAX_TEXT_LENGTH) };
}

export function validateFile(buffer: Buffer, type: 'pdf' | 'txt') {
    if (!buffer.length || buffer.length > MAX_FILE_BYTES) throw new Error('Upload exceeds size limit');
    if (type === 'pdf') {
        if (!/^%PDF-\d\.\d/.test(buffer.subarray(0, 9).toString('ascii'))) throw new Error('Invalid PDF');
    } else if (buffer.includes(0)) throw new Error('Invalid text file');
    else new TextDecoder('utf-8', { fatal: true }).decode(buffer);
}

export async function extractFile(buffer: Buffer, type: 'pdf' | 'txt', signal: AbortSignal, pdfCommand = '/usr/bin/pdftotext') {
    validateFile(buffer, type);
    signal.throwIfAborted();
    if (type === 'txt') return normalizeText(buffer.toString('utf8')).slice(0, MAX_TEXT_LENGTH);
    const text = await new Promise<string>((resolve, reject) => {
        const child = execFile('/usr/bin/prlimit', [
            '--as=268435456', '--cpu=8', '--nofile=64', '--', pdfCommand, '-f', '1', '-l', '50', '-enc', 'UTF-8', '-', '-',
        ], {
            encoding: 'utf8', timeout: 10_000, maxBuffer: 256_000, signal, killSignal: 'SIGKILL',
            env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
        }, (error, stdout) => error ? reject(new Error('PDF extraction failed')) : resolve(stdout));
        child.stdin?.on('error', () => {});
        child.stdin?.end(buffer);
    });
    return normalizeText(text).slice(0, MAX_TEXT_LENGTH);
}
