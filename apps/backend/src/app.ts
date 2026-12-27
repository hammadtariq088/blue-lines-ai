import { registerWooManagement, registerWooWebhooks } from "./woocommerce/routes.js";
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { organizationSchema, websiteSchema, websitePatchSchema, idSchema, type MemberRole } from '@blue-lines/shared';
import type { Env } from './env.js';
import { isBuilderPath } from './builder/routes.js';
import { runtimeFeatures } from './production.js';
import { registerSupport } from './support.js';
import { HttpError } from './http-error.js';
export { HttpError } from './http-error.js';
type Context = {
    db: SupabaseClient;
    userId: string;
    role?: MemberRole;
    platformAdmin?: boolean;
};
type Authenticator = (token: string) => Promise<Context>;
function check(error: {
    code?: string;
} | null) {
    if (error)
        throw new HttpError(error.code === '23505' ? 409 : error.code === '42501' ? 403 : 500, error.code === '23505' ? 'Record already exists' : error.code === '42501' ? 'Forbidden' : 'Database operation failed');
}
export function createApp(env: Env, authenticate?: Authenticator, configureInternalChat?: (app: express.Express) => void, configureWidget?: (app: express.Express) => void, isReady?: () => Promise<boolean>) {
    const app = express();
    app.disable('x-powered-by');
    if (env.NODE_ENV === 'production') app.set('trust proxy', env.RENDER_TRUST_PROXY_HOPS ?? 0);
    app.use((_req, res, next) => { res.locals.requestId = randomUUID(); res.setHeader('X-Request-ID', res.locals.requestId); next(); });
    app.use(helmet());
    registerWooWebhooks(app, env);
    if (env.NODE_ENV !== 'production' || runtimeFeatures(env).widget) configureWidget?.(app);
    app.use(cors({ origin(origin, cb) {
            if (!origin || env.CORS_ORIGINS.includes(origin))
                cb(null, true);
            else
                cb(new HttpError(403, 'Origin is not allowed'));
        }, methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['Authorization', 'Content-Type'] }));
    app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'blue-lines-ai-api' }));
    app.get('/ready', async (_req, res) => {
        const ready = isReady ? await isReady() : false;
        res.set('Cache-Control', 'no-store').status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' });
    });
    const json = express.json({ limit: '32kb' });
    app.use((req, res, next) => isBuilderPath(req.path) ? next() : json(req, res, next));
    app.use('/api', rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: { message: 'Too many requests' } } }));
    app.use('/api', async (req, res, next) => {
        const match = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? '');
        if (!match)
            throw new HttpError(401, 'Authentication required');
        const auth = authenticate ?? (async (token: string) => {
            const db = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { global: {
                headers: { Authorization: `Bearer ${token}` },
                fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.any(
                    [AbortSignal.timeout(8000), ...(init?.signal ? [init.signal] : [])],
                ) }),
            }, auth: { persistSession: false, autoRefreshToken: false } });
            const { data, error } = await db.auth.getUser(token);
            if (isAuthRetryableFetchError(error))
                throw new HttpError(503, 'Authentication service temporarily unavailable');
            if (error || !data.user)
                throw new HttpError(401, 'Invalid or expired token');
            return { db, userId: data.user.id };
        });
        res.locals.context = await auth(match[1]);
        res.setHeader('Cache-Control', 'no-store');
        next();
    });
    const ctx = (res: Response) => res.locals.context as Context;
    app.get('/api/organizations', async (_req, res) => { const { data, error } = await ctx(res).db.from('organizations').select('*').order('created_at').limit(100); check(error); res.json({ data }); });
    app.post('/api/organizations', async (req, res) => { const body = organizationSchema.parse(req.body); const { data, error } = await ctx(res).db.rpc('create_organization', { organization_name: body.name }); check(error); res.status(201).json({ data }); });
    app.use('/api/organizations/:organizationId', async (req, res, next) => {
        const organizationId = idSchema.parse(req.params.organizationId);
        const context = ctx(res);
        const { data: profile, error: profileError } = await context.db.from('profiles').select('platform_role').eq('id', context.userId).maybeSingle();
        check(profileError);
        context.platformAdmin = profile?.platform_role === 'platform_admin';
        const { data, error } = await context.db.from('organization_members').select('role').eq('organization_id', organizationId).eq('user_id', context.userId).maybeSingle();
        check(error);
        if (!data && !context.platformAdmin)
            throw new HttpError(403, 'Organization access denied');
        context.role = data?.role;
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !context.platformAdmin && !['organization_owner', 'organization_admin'].includes(context.role ?? ''))
            throw new HttpError(403, 'Administrator access required');
        next();
    });
    app.get('/api/organizations/:organizationId', async (req, res) => {
        const { data, error } = await ctx(res).db.from('organizations').select('*').eq('id', req.params.organizationId).maybeSingle();
        check(error);
        if (!data)
            throw new HttpError(404, 'Organization not found');
        res.json({ data });
    });
    app.patch('/api/organizations/:organizationId', async (req, res) => {
        const body = organizationSchema.parse(req.body);
        const { data, error } = await ctx(res).db.from('organizations').update(body).eq('id', req.params.organizationId).select().maybeSingle();
        check(error);
        if (!data)
            throw new HttpError(404, 'Organization not found');
        res.json({ data });
    });
    app.delete('/api/organizations/:organizationId', async (req, res) => {
        const c = ctx(res);
        if (!c.platformAdmin && c.role !== 'organization_owner')
            throw new HttpError(403, 'Owner access required');
        const { data, error } = await c.db.from('organizations').delete().eq('id', req.params.organizationId).select('id').maybeSingle();
        check(error);
        if (!data)
            throw new HttpError(404, 'Organization not found');
        res.status(204).end();
    });
    app.get('/api/organizations/:organizationId/websites', async (req, res) => { const { data, error } = await ctx(res).db.from('websites').select('*').eq('organization_id', req.params.organizationId).order('created_at').limit(100); check(error); res.json({ data }); });
    app.post('/api/organizations/:organizationId/websites', async (req, res) => { const body = websiteSchema.parse(req.body); const { data, error } = await ctx(res).db.from('websites').insert({ ...body, organization_id: req.params.organizationId }).select().single(); check(error); res.status(201).json({ data }); });
    app.get('/api/organizations/:organizationId/websites/:websiteId', async (req, res) => {
        const id = idSchema.parse(req.params.websiteId);
        const { data, error } = await ctx(res).db.from('websites').select('*').eq('organization_id', req.params.organizationId).eq('id', id).maybeSingle();
        check(error);
        if (!data)
            throw new HttpError(404, 'Website not found');
        res.json({ data });
    });
    app.patch('/api/organizations/:organizationId/websites/:websiteId', async (req, res) => {
        const body = websitePatchSchema.parse(req.body);
        const id = idSchema.parse(req.params.websiteId);
        const { data, error } = await ctx(res).db.from('websites').update(body).eq('organization_id', req.params.organizationId).eq('id', id).select().maybeSingle();
        check(error);
        if (!data)
            throw new HttpError(404, 'Website not found');
        res.json({ data });
    });
    app.delete('/api/organizations/:organizationId/websites/:websiteId', async (req, res) => {
        const id = idSchema.parse(req.params.websiteId);
        const { data, error } = await ctx(res).db.from('websites').delete().eq('organization_id', req.params.organizationId).eq('id', id).select('id').maybeSingle();
        check(error);
        if (!data)
            throw new HttpError(404, 'Website not found');
        res.status(204).end();
    });
    if (runtimeFeatures(env).support) registerSupport(app);
    registerWooManagement(app, env);
    configureInternalChat?.(app);
    app.use((_req, _res, next) => next(new HttpError(404, 'Not found')));
    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (res.headersSent) {
            res.destroy();
            return;
        }
        const status = error instanceof ZodError ? 400 : error instanceof HttpError ? error.status : (error as {
            status?: number;
        })?.status === 413 ? 413 : error instanceof SyntaxError ? 400 : 500;
        const message = error instanceof ZodError ? 'Invalid request' : error instanceof HttpError ? error.message : status === 400 ? 'Malformed JSON' : status === 413 ? 'Request too large' : 'Internal server error';
        if (error instanceof HttpError && typeof error.details?.retryAfterSeconds === 'number') {
            res.set('Retry-After', String(error.details.retryAfterSeconds));
        }
        res.status(status).json({ error: { message, requestId: res.locals.requestId,
            ...(error instanceof HttpError && error.details ? { details: error.details } : {}),
            ...(error instanceof ZodError ? { fields: error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) } : {}) } });
    });
    return app;
}
