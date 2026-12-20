import { createClient } from '@supabase/supabase-js';
import type { Env } from './env.js';
import { runtimeFeatures } from './production.js';
import { EMBEDDING_DIMENSIONS } from './chat/openai.js';

export function databaseReadiness(env: Env) {
    const client = (key: string) => createClient(env.SUPABASE_URL, key, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(2500) }) },
    });
    const db = client(env.SUPABASE_ANON_KEY);
    const features = runtimeFeatures(env);
    const privileged = env.NODE_ENV === 'production' && (features.testChat || features.widget)
        ? client(features.rpcKey!) : undefined;
    let check: Promise<boolean> | undefined;
    let lastCheck = 0;
    return () => {
        const now = Date.now();
        if (!check || now - lastCheck >= 5000) {
            lastCheck = now;
            check = (async () => {
                const results = await Promise.all([
                    db.rpc('deployment_readiness'), privileged?.rpc('knowledge_dimensions'),
                ]);
                if (features.support) {
                    const support = await db.rpc('support_readiness');
                    if (support.error || support.data !== true) return false;
                }
                if (env.WOOCOMMERCE_MANAGEMENT_ENABLED === 'true' || env.WOOCOMMERCE_SYNC_ENABLED === 'true') {
                    const woo = await db.rpc('woo_readiness');
                    if (woo.error || woo.data !== true) return false;
                }
                return results.every(result => !result || (!result.error && result.data === EMBEDDING_DIMENSIONS));
            })().catch(() => false);
        }
        return check;
    };
}
