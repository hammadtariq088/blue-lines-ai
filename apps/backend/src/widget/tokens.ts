import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const scopeSchema = z.object({
    session: z.uuid(), tenant: z.uuid(), site: z.uuid(), bot: z.uuid(), publicId: z.uuid(), origin: z.string().max(360), live: z.boolean(),
}).strict();
const claimsSchema = scopeSchema.extend({ v: z.union([z.literal(1), z.literal(2)]), exp: z.number().int() });
export type VisitorScope = z.infer<typeof scopeSchema>;
const lifetime = 900;

export function visitorTokens(secret: string) {
    const key = Buffer.from(secret, 'hex');
    if (key.length !== 32 || !/^[0-9a-f]{64}$/i.test(secret)) throw new Error('Widget signing key must contain 32 bytes');
    const sign = (value: string) => createHmac('sha256', key).update(value).digest();
    return {
        issue(scope: VisitorScope, now = Date.now(), resume = false) {
            const body = Buffer.from(JSON.stringify({ ...scopeSchema.parse(scope), v: resume ? 2 : 1, exp: Math.floor(now / 1000) + (resume ? 86400 : lifetime) })).toString('base64url');
            return body + '.' + sign('session:' + body).toString('base64url');
        },
        verify(token: string, origin: string, live: boolean, now = Date.now(), resume = false): VisitorScope | undefined {
            if (token.length > 1500 || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(token)) return;
            const [body, mac] = token.split('.');
            const actual = Buffer.from(mac, 'base64url');
            const expected = sign('session:' + body);
            if (actual.length !== expected.length || actual.toString('base64url') !== mac || !timingSafeEqual(actual, expected)) return;
            try {
                const parsed = claimsSchema.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
                if (!parsed.success || parsed.data.v !== (resume ? 2 : 1) || parsed.data.exp <= Math.floor(now / 1000) || parsed.data.origin !== origin || parsed.data.live !== live) return;
                return scopeSchema.parse(scopeSchema.strip().parse(parsed.data));
            } catch { return; }
        },
        fingerprint(address: string) { return sign('ip:' + address).toString('hex'); },
    };
}
