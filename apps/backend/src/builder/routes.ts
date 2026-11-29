import express, { type Express, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { BUILDER_ASSET_BYTES, builderSave } from '@blue-lines/shared';
import { HttpError } from '../http-error.js';

export const builderRoute = '/api/organizations/:organizationId/websites/:websiteId/builder';
export const isBuilderPath = (path: string) => /^\/api\/organizations\/[^/]+\/websites\/[^/]+\/builder(?:\/|$)/i.test(path);
const version = z.object({ revision: z.number().int().nonnegative() }).strict();
type Caller = { db: SupabaseClient; role?: string };

export function verifyBuilderPng(value: string | null) {
    if (value === null) return;
    const encoded = value.slice('data:image/png;base64,'.length);
    const bytes = Buffer.from(encoded, 'base64');
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const valid = value.startsWith('data:image/png;base64,') && bytes.toString('base64') === encoded &&
        bytes.length >= 45 && bytes.length <= BUILDER_ASSET_BYTES &&
        bytes.subarray(0, 8).equals(png) && bytes.readUInt32BE(8) === 13 &&
        bytes.toString('ascii', 12, 16) === 'IHDR' &&
        bytes.readUInt32BE(16) >= 1 && bytes.readUInt32BE(16) <= 512 &&
        bytes.readUInt32BE(20) >= 1 && bytes.readUInt32BE(20) <= 512 &&
        bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'));
    if (!valid) throw new HttpError(400, 'Use a PNG up to 24 KB and 512 × 512 pixels');
}

function builderError(code: string | undefined) {
    if (code === '42501') return new HttpError(403, 'Chatbot builder access denied');
    if (code === 'P0002') return new HttpError(404, 'Chatbot or website not found');
    if (code === '40001' || code === '55P03') return new HttpError(409, 'This draft changed. Reload it before continuing.');
    if (code === '22023' || code === '23514') return new HttpError(400, 'Invalid configuration or knowledge selection');
    if (code === '54000') return new HttpError(429, 'The website chatbot limit was reached');
    return new HttpError(503, 'The chatbot builder is unavailable. Verify the builder migration.');
}

export function registerBuilder(app: Express, liveTesting: boolean) {
    const caller = (res: Response) => res.locals.context as Caller;
    app.use(builderRoute, (req, res, next) => {
        const tenant = z.uuid().parse(req.params.organizationId);
        const site = z.uuid().parse(req.params.websiteId);
        if (caller(res).role !== 'organization_owner' && caller(res).role !== 'organization_admin') {
            throw new HttpError(403, 'Organization administrator access required');
        }
        res.locals.builderScope = { tenant, site };
        next();
    }, express.json({ limit: '96kb' }));

    async function run(res: Response, operation: string, bot: string | null, payload: object = {}) {
        const { data, error } = await caller(res).db.rpc('chatbot_builder', {
            ...res.locals.builderScope, operation, bot, payload,
        });
        if (error) throw builderError(error.code);
        return data;
    }

    app.get(builderRoute, async (_req, res) => res.json({ data: { bots: await run(res, 'list', null), liveTesting } }));
    app.get(builderRoute + '/:botId', async (req, res) => res.json({ data: await run(res, 'detail', z.uuid().parse(req.params.botId)) }));
    for (const [method, suffix] of [['post', ''], ['patch', '/:botId']] as const) {
        app[method](builderRoute + suffix, async (req, res) => {
            const payload = builderSave.parse(req.body);
            verifyBuilderPng(payload.draft.widget.avatar);
            verifyBuilderPng(payload.draft.widget.logo);
            const data = await run(res, 'save', suffix ? z.uuid().parse(req.params.botId) : null, payload);
            res.status(suffix ? 200 : 201).json({ data });
        });
    }
    for (const operation of ['publish', 'disable', 'duplicate'] as const) {
        app.post(builderRoute + '/:botId/' + operation, async (req, res) => {
            const data = await run(res, operation, z.uuid().parse(req.params.botId), version.parse(req.body));
            res.status(operation === 'duplicate' ? 201 : 200).json({ data });
        });
    }
    app.delete(builderRoute + '/:botId', async (req, res) => {
        await run(res, 'delete', z.uuid().parse(req.params.botId), version.parse(req.body));
        res.status(204).end();
    });
}
