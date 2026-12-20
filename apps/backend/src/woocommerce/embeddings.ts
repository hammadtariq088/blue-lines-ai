import { z } from 'zod';
import { wooId } from '@blue-lines/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createOpenAIClient, embeddingProvider } from '../chat/openai.js';
import type { Env } from '../env.js';
import { meteredEmbeddings } from '../knowledge/store.js';
import type { catalogPage } from './catalog.js';
import { wooRpc } from './db.js';

export function productEmbedder(env: Env, db: SupabaseClient) {
    if (env.WOOCOMMERCE_EMBEDDINGS_ENABLED !== 'true') return;
    const model = env.OPENAI_EMBEDDING_MODEL!;
    const embed = embeddingProvider(createOpenAIClient(env), model);
    return async (scope: { tenant: string; site: string; store: string; run: string },
        page: Awaited<ReturnType<typeof catalogPage>>, signal: AbortSignal) => {
        const operate = (operation: string, payload: unknown) => wooRpc(db, 'woo_embed', { ...scope, operation, payload });
        const products = page.rows.filter(row => row.product !== undefined);
        const plan = z.object({ bot: z.uuid(), ids: z.array(wooId).max(20) }).nullable().parse(
            await operate('plan', products.map(row => ({ id: row.id, text: row.product!.embeddingText }))));
        if (!plan) return;
        const pending = products.filter(row => plan.ids.includes(row.id));
        const meter = meteredEmbeddings({
            rpc: (name, params) => name === 'knowledge_reserve'
                ? operate('reserve', { amount: params?.amount, projectLimit: params?.project_limit })
                : wooRpc(db, 'knowledge_embed_finish', params ?? {}),
        }, embed, { model, budget: env.OPENAI_DAILY_TOKEN_BUDGET!, usdPerMillion: env.OPENAI_EMBEDDING_USD_PER_MILLION! });
        for (let i = 0; i < pending.length; i += 5) {
            const batch = pending.slice(i, i + 5);
            const vectors = await meter.embed({ tenant: scope.tenant, site: scope.site, bot: plan.bot, actor: scope.run },
                batch.map(row => row.product!.embeddingText), signal);
            batch.forEach((row, index) => { row.vector = JSON.stringify(vectors[index]); });
        }
    };
}
