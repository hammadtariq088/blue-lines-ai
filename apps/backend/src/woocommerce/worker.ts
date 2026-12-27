import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { wooCredentials, wooCurrency, wooOrigin } from '@blue-lines/shared';
import { KnowledgeDiagnostic } from '../knowledge/diagnostics.js';
import { readEnv } from '../env.js';
import { decryptCredential } from '../security.js';
import { catalogPage } from './catalog.js';
import { wooClient, WooError } from './client.js';
import { productEmbedder } from './embeddings.js';
import { credentialScope, wooRpc, wooRuntimeDb } from './db.js';

const env = readEnv();
if (env.WOOCOMMERCE_SYNC_ENABLED !== 'true') throw new Error('WooCommerce synchronization is disabled');
const db = wooRuntimeDb(env);
const embedProducts = productEmbedder(env, db);
const shutdown = new AbortController();
for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => shutdown.abort());

const claim = z.object({
    id: z.uuid(), tenant: z.uuid(), site: z.uuid(), origin: wooOrigin, credentials: z.string(),
    currency: wooCurrency, page: z.number().int().min(1).max(1000), modifiedAfter: z.string().nullable(),
});
while (!shutdown.signal.aborted) {
    const run = randomUUID();
    try {
        const item = claim.nullable().parse(await wooRpc(db, 'woo_claim', { run }));
        if (item) {
            const write = (operation: string, payload: unknown) => wooRpc(db, 'woo_checkpoint', {
                tenant: item.tenant, site: item.site, store: item.id, run, operation, payload,
            });
            try {
                const credentials = wooCredentials.parse(JSON.parse(decryptCredential(item.credentials,
                    env.WOOCOMMERCE_ENCRYPTION_KEY!, credentialScope(item.tenant, item.site, item.id, 'api'))));
                const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(50_000)]);
                const page = await catalogPage(wooClient(item.origin, credentials), item, signal);
                await embedProducts?.({ tenant: item.tenant, site: item.site, store: item.id, run }, page, signal).catch(error => {
                    const quota = error instanceof KnowledgeDiagnostic ? error.quotaError : undefined;
                    if (quota) console.warn('Catalog embeddings skipped', quota.details);
                    // Lexical catalog remains usable when optional embeddings are unavailable.
                });
                await write('page', page);
            } catch (error) {
                if (!shutdown.signal.aborted) {
                    const diagnostic = error instanceof WooError ? error : new WooError('Catalog checkpoint failed. Run a new full sync if retries fail.', true);
                    await write('failure', { error: diagnostic.message, retry: diagnostic.retry, wait: diagnostic.wait });
                }
            }
        }
    } catch {
        if (!shutdown.signal.aborted) console.warn('WooCommerce worker could not claim or checkpoint a page.');
    }
    await delay(2500, undefined, { signal: shutdown.signal }).catch(() => {});
}
