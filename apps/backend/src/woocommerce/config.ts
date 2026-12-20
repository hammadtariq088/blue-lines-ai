import { z } from 'zod';

const flag = z.enum(['true', 'false']).optional();
export const wooEnv = z.object({
    WOOCOMMERCE_MANAGEMENT_ENABLED: flag,
    WOOCOMMERCE_SYNC_ENABLED: flag,
    WOOCOMMERCE_EMBEDDINGS_ENABLED: flag,
    PRODUCTION_WOOCOMMERCE_SHOPPING_ENABLED: flag,
    PRODUCTION_WOOCOMMERCE_CART_ENABLED: flag,
    PRODUCTION_WOOCOMMERCE_ORDER_TRACKING_ENABLED: flag,
    WOOCOMMERCE_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
});

type WooEnv = z.infer<typeof wooEnv> & {
    SUPABASE_PRODUCTION_RPC_KEY?: string;
    SUPABASE_ANON_KEY: string;
    OPENAI_API_KEY?: string;
    OPENAI_EMBEDDING_MODEL?: string;
    OPENAI_EMBEDDING_USD_PER_MILLION?: number;
    OPENAI_DAILY_TOKEN_BUDGET?: number;
    NODE_ENV: string;
    PRODUCTION_WIDGET_ENABLED?: 'true' | 'false';
};

export function checkWooEnv(env: WooEnv, ctx: z.RefinementCtx) {
    const require = (key: keyof WooEnv, condition: unknown, message: string) => {
        if (!condition) ctx.addIssue({ code: 'custom', path: [key], message });
    };
    if (env.WOOCOMMERCE_MANAGEMENT_ENABLED === 'true' || env.WOOCOMMERCE_SYNC_ENABLED === 'true') {
        require('WOOCOMMERCE_ENCRYPTION_KEY', env.WOOCOMMERCE_ENCRYPTION_KEY, 'Required for WooCommerce credentials');
    }
    if (env.WOOCOMMERCE_SYNC_ENABLED === 'true') {
        require('SUPABASE_PRODUCTION_RPC_KEY', env.SUPABASE_PRODUCTION_RPC_KEY &&
            env.SUPABASE_PRODUCTION_RPC_KEY !== env.SUPABASE_ANON_KEY, 'Required for scoped WooCommerce worker and webhook RPCs');
    }
    if (env.WOOCOMMERCE_EMBEDDINGS_ENABLED === 'true') {
        require('WOOCOMMERCE_EMBEDDINGS_ENABLED', env.WOOCOMMERCE_SYNC_ENABLED === 'true' && env.OPENAI_API_KEY &&
            env.OPENAI_DAILY_TOKEN_BUDGET && env.OPENAI_EMBEDDING_MODEL === 'text-embedding-3-small' &&
            env.OPENAI_EMBEDDING_USD_PER_MILLION !== undefined, 'Requires sync, shared AI quota and text-embedding-3-small pricing');
    }
    if (env.PRODUCTION_WOOCOMMERCE_SHOPPING_ENABLED === 'true') {
        require('PRODUCTION_WOOCOMMERCE_SHOPPING_ENABLED', env.NODE_ENV === 'production' &&
            env.PRODUCTION_WIDGET_ENABLED === 'true' && env.WOOCOMMERCE_SYNC_ENABLED === 'true',
        'Requires production widget and WooCommerce synchronization');
    }
    for (const key of ['PRODUCTION_WOOCOMMERCE_CART_ENABLED', 'PRODUCTION_WOOCOMMERCE_ORDER_TRACKING_ENABLED'] as const) {
        if (env[key] === 'true') require(key, env.PRODUCTION_WOOCOMMERCE_SHOPPING_ENABLED === 'true', 'Requires production shopping');
    }
}
