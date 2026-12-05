import { z } from 'zod';

export function widgetOrigin(value: string) {
    try {
        const url = new URL(value);
        if (url.origin === value && ['https:', 'http:'].includes(url.protocol) &&
            /^[a-z0-9.-]+$/.test(url.hostname) && !url.username && !url.password) return url;
    } catch { /* Invalid origin. */ }
}

export const widgetEnv = z.object({
    WIDGET_DEV_ENABLED: z.enum(['true', 'false']).optional(),
    WIDGET_DEV_LIVE: z.enum(['true', 'false']).optional(),
    WIDGET_SESSION_SIGNING_KEY: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
    WIDGET_DEV_ORIGINS: z.string().transform(s => s.split(',').map(origin => origin.trim()))
        .refine(list => list.length > 0 && list.length <= 12 && list.every(item => Boolean(widgetOrigin(item))), 'Use exact HTTP(S) origins').optional(),
    WIDGET_ASSET_DIR: z.string().trim().min(1).optional(),
});

export function checkWidgetEnv(env: z.infer<typeof widgetEnv> & {
    NODE_ENV: string; INTERNAL_CHAT_ENABLED?: string; SUPABASE_CHAT_RPC_SERVICE_KEY?: string;
}, ctx: z.RefinementCtx) {
    const issue = (key: string, message: string) => ctx.addIssue({ code: 'custom', path: [key], message });
    if (env.WIDGET_DEV_ENABLED === 'true' &&
        (env.NODE_ENV !== 'development' || !env.WIDGET_SESSION_SIGNING_KEY || !env.WIDGET_DEV_ORIGINS || !env.SUPABASE_CHAT_RPC_SERVICE_KEY)) {
        issue('WIDGET_DEV_ENABLED', 'Requires private development, a signing key, exact origins and the dev RPC key');
    }
    if (env.WIDGET_DEV_LIVE === 'true' && (env.WIDGET_DEV_ENABLED !== 'true' || env.INTERNAL_CHAT_ENABLED !== 'true')) {
        issue('WIDGET_DEV_LIVE', 'Requires separately approved private OpenAI testing and the development widget');
    }
}
