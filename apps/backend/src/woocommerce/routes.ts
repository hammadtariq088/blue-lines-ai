import express, { type Express, type Response } from 'express';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { empty, wooAnalyticsQuery, wooConnect, wooId, wooSearch, wooSettings } from '@blue-lines/shared';
import type { Env } from '../env.js';
import { HttpError } from '../http-error.js';
import { decryptCredential, encryptCredential } from '../security.js';
import { probeWoo } from './catalog.js';
import { wooClient, WooError } from './client.js';
import { credentialScope, wooRpc, wooRuntimeDb } from './db.js';

const root = '/api/organizations/:organizationId/websites/:websiteId/woocommerce';
const scopeSchema = z.object({ organizationId: z.uuid(), websiteId: z.uuid() });
const storeParams = scopeSchema.extend({ id: z.uuid() });
const stored = z.object({ id: z.uuid(), origin: z.string() }).nullable();
const hookInput = z.object({ secret: z.string().regex(/^[a-fA-F0-9]{64}$/) }).strict();
const queue = z.object({ full: z.boolean() }).strict();

function caller(res: Response) {
    return (res.locals.context as { db: SupabaseClient }).db;
}

export function registerWooManagement(app: Express, env: Env) {
    if (env.WOOCOMMERCE_MANAGEMENT_ENABLED !== 'true') return;
    const admin = (res: Response, p: z.infer<typeof scopeSchema>, operation: string, payload: object = {}) =>
        wooRpc(caller(res), 'woo_admin', { tenant: p.organizationId, site: p.websiteId, operation, payload });
    const limitProbe = rateLimit({ windowMs: 60000, limit: 8, standardHeaders: 'draft-8', legacyHeaders: false });
    app.get('/api/organizations/:organizationId/woocommerce-analytics', async (req, res) => {
        const tenant = z.uuid().parse(req.params.organizationId);
        const query = wooAnalyticsQuery.parse(req.query);
        res.json({ data: await wooRpc(caller(res), 'woo_analytics', { tenant, site: query.website ?? null,
            bot: query.bot ?? null, from_day: query.from, through_day: query.to }) });
    });
    app.get(root, async (req, res) => {
        const store = await admin(res, scopeSchema.parse(req.params), 'status');
        res.json({ data: { store, syncEnabled: env.WOOCOMMERCE_SYNC_ENABLED === 'true' } });
    });
    app.post(root, limitProbe, async (req, res) => {
        const p = scopeSchema.parse(req.params);
        const input = wooConnect.parse(req.body);
        const current = stored.parse(await admin(res, p, 'status'));
        const { data: website, error } = await caller(res).from('websites').select('url')
            .eq('organization_id', p.organizationId).eq('id', p.websiteId).maybeSingle();
        if (error || !website) throw new HttpError(404, 'Registered website unavailable');
        if (new URL(website.url).origin !== input.origin || (current && current.origin !== input.origin)) {
            throw new HttpError(400, 'The store origin must match the selected website. Disconnect before changing stores.');
        }
        const id = current?.id ?? randomUUID();
        let info;
        try { info = await probeWoo(wooClient(input.origin, input.credentials), AbortSignal.timeout(14_000)); }
        catch (error) {
            if (error instanceof WooError) throw new HttpError(502, error.message);
            throw error;
        }
        const credentials = encryptCredential(JSON.stringify(input.credentials), env.WOOCOMMERCE_ENCRYPTION_KEY!,
            credentialScope(p.organizationId, p.websiteId, id, 'api'));
        await admin(res, p, 'connect', { id, name: input.name, origin: input.origin, originHost: new URL(input.origin).hostname,
            credentials, currency: info.currency });
        res.json({ data: { id, ...info } });
    });
    app.patch(root + '/:id', async (req, res) => {
        const p = storeParams.parse(req.params);
        await admin(res, p, 'settings', { id: p.id, ...wooSettings.parse(req.body) });
        res.status(204).end();
    });
    app.delete(root + '/:id', async (req, res) => {
        const p = storeParams.parse(req.params);
        await admin(res, p, 'disconnect', { id: p.id });
        res.status(204).end();
    });
    app.get(root + '/:id/catalog', async (req, res) => {
        const p = storeParams.parse(req.params);
        res.json({ data: await admin(res, p, 'catalog', { id: p.id, ...wooSearch.parse(req.query) }) });
    });
    if (env.WOOCOMMERCE_SYNC_ENABLED !== 'true') return;
    app.post(root + '/:id/sync', async (req, res) => {
        const p = storeParams.parse(req.params);
        await admin(res, p, 'queue', { id: p.id, ...queue.parse(req.body) });
        res.status(202).json({ data: { queued: true } });
    });
    app.post(root + '/:id/cancel', async (req, res) => {
        const p = storeParams.parse(req.params);
        empty.parse(req.body);
        await admin(res, p, 'cancel', { id: p.id });
        res.status(204).end();
    });
    app.post(root + '/:id/webhook', async (req, res) => {
        const p = storeParams.parse(req.params);
        const { secret } = hookInput.parse(req.body);
        await admin(res, p, 'webhook', { id: p.id, secret: encryptCredential(secret, env.WOOCOMMERCE_ENCRYPTION_KEY!,
            credentialScope(p.organizationId, p.websiteId, p.id, 'webhook')) });
        res.status(204).end();
    });
}

const hook = z.object({ tenant: z.uuid(), site: z.uuid(), secret: z.string() });
const deliveryId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const topics = z.enum(['product.created','product.updated','product.deleted','product.restored']);
export function authenticDelivery(body: Buffer, signature: string, secret: string) {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
    const actual = Buffer.from(signature, 'base64');
    return actual.toString('base64') === signature && timingSafeEqual(actual, createHmac('sha256', secret).update(body).digest());
}

export function registerWooWebhooks(app: Express, env: Env) {
    if (env.WOOCOMMERCE_SYNC_ENABLED !== 'true') return;
    const db = wooRuntimeDb(env);
    app.post('/webhooks/woocommerce/:id',
        rateLimit({ windowMs: 60000, limit: 180, standardHeaders: 'draft-8', legacyHeaders: false }),
        express.raw({ type: ['application/json', 'application/x-www-form-urlencoded'], limit: '256kb', inflate: false }),
        async (req, res) => {
            const id = z.uuid().parse(req.params.id);
            const signature = req.get('X-WC-Webhook-Signature') ?? '';
            if (!Buffer.isBuffer(req.body) || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) throw new HttpError(401, 'Invalid webhook');
            const operate = (operation: string, payload: object = {}) => wooRpc(db, 'woo_webhook', { store: id, operation, payload });
            const configured = hook.safeParse(await operate('secret'));
            if (!configured.success) throw new HttpError(401, 'Invalid webhook');
            const c = configured.data;
            const secret = decryptCredential(c.secret, env.WOOCOMMERCE_ENCRYPTION_KEY!, credentialScope(c.tenant, c.site, id, 'webhook'));
            if (!authenticDelivery(req.body, signature, secret)) throw new HttpError(401, 'Invalid webhook');
            if (req.is('application/x-www-form-urlencoded')) {
                if (!/^webhook_id=\d+$/.test(req.body.toString('utf8'))) throw new HttpError(400, 'Invalid webhook ping');
                res.status(204).end();
                return;
            }
            topics.parse(req.get('X-WC-Webhook-Topic'));
            const delivery = deliveryId.parse(req.get('X-WC-Webhook-Delivery-ID'));
            const event = z.object({ id: wooId }).parse(JSON.parse(req.body.toString('utf8')));
            await operate('queue', { envelope: c.secret, digest: createHash('sha256').update(req.body).digest('hex'),
                delivery, productId: event.id });
            res.status(202).end();
        });
}
