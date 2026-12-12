import express, { type Express, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { knowledgeCancelSchema, knowledgeQueueSchema } from '@blue-lines/shared';
import { HttpError } from '../http-error.js';
import { MAX_FILE_BYTES, validateFile } from './content.js';
import { approvedUrl } from './crawl.js';
import { knowledgeRpcError, type KnowledgeScope, type KnowledgeStore } from './store.js';

const root = '/api/organizations/:organizationId/websites/:websiteId/knowledge';
const common = { title: z.string().trim().min(2).max(180), bot: z.uuid() };
const sourceInput = z.discriminatedUnion('type', [
    z.object({ ...common, type: z.enum(['manual','faq']), text: z.string().trim().min(1).max(5000) }).strict(),
    z.object({ ...common, type: z.enum(['url','sitemap']), location: z.url().max(1800), permission: z.literal(true) }).strict(),
    z.object({ ...common, type: z.enum(['pdf','txt']) }).strict(),
]);
const result = z.object({ id: z.uuid(), jobId: z.uuid().nullable().optional(), path: z.string().nullable().optional() });
type Caller = { db: SupabaseClient; userId: string; role?: string };

export function registerKnowledge(app: Express, store: KnowledgeStore | undefined, options: { production?: boolean; ingestion: boolean; crawl: boolean }) {
    const caller = (res: Response) => res.locals.context as Caller;
    const scope = (res: Response) => res.locals.knowledgeScope as KnowledgeScope & { url: string };
    app.use(root, async (req, res, next) => {
        const tenant = z.uuid().parse(req.params.organizationId);
        const site = z.uuid().parse(req.params.websiteId);
        const { db, userId, role } = caller(res);
        if (role !== 'organization_owner' && role !== 'organization_admin') throw new HttpError(403, 'Organization administrator access required');
        const { data, error } = await db.from('websites').select('url').eq('organization_id', tenant).eq('id', site).maybeSingle();
        if (error) throw new HttpError(503, 'Website scope could not be verified');
        if (!data) throw new HttpError(404, 'Website not found');
        res.locals.knowledgeScope = { tenant, site, actor: userId, url: data.url };
        next();
    });
    async function callerRpc(res: Response, name: string, args: Record<string, unknown> = {}) {
        const { tenant, site } = scope(res);
        const { data, error } = await caller(res).db.rpc(name, { ...args, tenant, site });
        if (error) throw knowledgeRpcError(error.code);
        return data;
    }
    async function manage(res: Response, operation: string, source: string, payload = {}) {
        const { tenant, site, actor } = scope(res);
        if (options.production) return callerRpc(res, 'manage_knowledge_source', { source, operation, payload });
        if (!store) throw new HttpError(503, 'Knowledge ingestion unavailable');
        return store.rpc('knowledge_manage', { tenant, site, actor, operation, source, payload });
    }
    function validatedSource(raw: unknown, siteUrl: string) {
        const input = sourceInput.parse(raw);
        if (input.type === 'url' || input.type === 'sitemap') {
            try { return { ...input, location: approvedUrl(input.location, new URL(siteUrl).hostname).href }; }
            catch { throw new HttpError(400, 'URL must be a public HTTPS path on the selected website'); }
        }
        return input;
    }
    app.get(root + '/chatbots', async (_req, res) => {
        const { tenant, site } = scope(res);
        const { data, error } = await caller(res).db.from('chatbots').select('id,name,status')
            .eq('organization_id', tenant).eq('website_id', site).order('created_at', { ascending: false }).limit(50);
        if (error) throw new HttpError(503, 'Chatbot list unavailable');
        res.json({ data });
    });
    app.get(root, async (_req, res) => {
        const sources = await callerRpc(res, 'knowledge_directory');
        res.json({ data: { sources, capabilities: {
            ingestion: options.ingestion, crawl: options.crawl, automatic: Boolean(options.production),
        } } });
    });
    app.get(root + '/:sourceId', async (req, res) => {
        res.json({ data: await manage(res, 'detail', z.uuid().parse(req.params.sourceId)) });
    });
    app.post(root, async (req, res) => {
        const input = validatedSource(req.body, scope(res).url);
        if (input.type === 'pdf' || input.type === 'txt') throw new HttpError(400, 'Use the private file upload endpoint');
        const data = result.parse(await manage(res, 'create', randomUUID(), input));
        res.status(201).json({ data: { id: data.id } });
    });
    app.post(root + '/files', express.raw({ type: ['application/pdf','text/plain'], limit: MAX_FILE_BYTES }), async (req, res) => {
        const type = req.is('application/pdf') ? 'pdf' : req.is('text/plain') ? 'txt' : null;
        if (!type || !Buffer.isBuffer(req.body)) throw new HttpError(400, 'Upload a PDF or UTF-8 text file');
        const metadata = z.strictObject(common).parse(req.query);
        try { validateFile(req.body, type); }
        catch { throw new HttpError(400, 'File type, size, or encoding is invalid'); }
        const source = randomUUID();
        const { tenant, site } = scope(res);
        const expectedPath = `${tenant}/${site}/${source}.${type}`;
        const created = result.parse(await manage(res, 'create', source, { ...metadata, type }));
        if (created.path !== expectedPath) throw new HttpError(503, 'Private attachment scope could not be verified');
        // A failed upload leaves an identifiable source for authorized cleanup.
        const contentType = type === 'pdf' ? 'application/pdf' : 'text/plain';
        if (options.production) {
            const { error } = await caller(res).db.storage.from('knowledge-documents').upload(expectedPath, req.body, { contentType, upsert: false });
            if (error) throw new HttpError(503, 'Private file upload failed');
        } else {
            await store!.upload(expectedPath, req.body, contentType);
        }
        await manage(res, 'uploaded', source);
        res.status(201).json({ data: { id: source } });
    });
    app.patch(root + '/:sourceId', async (req, res) => {
        const data = result.parse(await manage(res, 'edit', z.uuid().parse(req.params.sourceId), validatedSource(req.body, scope(res).url)));
        res.json({ data: { id: data.id } });
    });
    app.post(root + '/:sourceId/jobs', async (req, res) => {
        if (!options.ingestion) throw new HttpError(409, 'Knowledge ingestion is disabled');
        const source = z.uuid().parse(req.params.sourceId);
        const { permission } = knowledgeQueueSchema.parse(req.body ?? {});
        const details = z.object({ type: z.string() }).parse(await manage(res, 'detail', source));
        if (details.type === 'url' || details.type === 'sitemap') {
            if (!options.crawl) throw new HttpError(409, 'Website crawling is disabled');
            if (options.production && !permission) throw new HttpError(400, 'Confirm permission to crawl this website before queueing it');
        }
        const data = result.parse(options.production
            ? await callerRpc(res, 'queue_knowledge_source', { source, crawl_approved: permission ?? false })
            : await manage(res, 'queue', source));
        res.status(202).json({ data: { jobId: data.jobId } });
    });
    app.post(root + '/:sourceId/cancel', async (req, res) => {
        const source = z.uuid().parse(req.params.sourceId);
        const { jobId } = knowledgeCancelSchema.parse(req.body ?? {});
        if (jobId) await callerRpc(res, 'cancel_knowledge_job', { source, job: jobId });
        else await manage(res, 'cancel', source);
        res.status(204).end();
    });
    app.delete(root + '/:sourceId', async (req, res) => {
        const source = z.uuid().parse(req.params.sourceId);
        const data = result.parse(await manage(res, 'delete', source));
        const { tenant, site } = scope(res);
        if (!options.production && store && (data.path === `${tenant}/${site}/${source}.pdf` || data.path === `${tenant}/${site}/${source}.txt`)) {
            await store.cleanup(data.path).catch(() => {});
        }
        res.status(204).end();
    });
}
