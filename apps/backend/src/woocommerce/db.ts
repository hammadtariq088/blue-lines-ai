import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../env.js';
import { chatQuotaError } from '../chat/quota.js';
import { HttpError } from '../http-error.js';

export async function wooRpc(db: SupabaseClient, name: string, params: Record<string, unknown>) {
    const { data, error } = await db.rpc(name, params);
    if (error) {
        if (error.code === '42501') throw new HttpError(403, 'WooCommerce administrator access required');
        if (error.code === 'P0002') throw new HttpError(404, 'WooCommerce connection or website unavailable');
        if (error.code === '23505') throw new HttpError(409, 'Store settings changed. Reload and try again.');
        if (error.code === '23503' || error.code === '22023') throw new HttpError(400, 'Check the registered store origin and website chatbot selection.');
        if (error.code === '54000') throw chatQuotaError(error.message, error.details);
        throw new HttpError(503, 'WooCommerce database operation unavailable');
    }
    return data as unknown;
}
export function wooRuntimeDb(env: Env) {
    return createClient(env.SUPABASE_URL, env.SUPABASE_PRODUCTION_RPC_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }) },
    });
}

export function credentialScope(tenant: string, site: string, id: string, purpose: 'api' | 'webhook') {
    return ['woocommerce', tenant, site, id, purpose].join(':');
}
