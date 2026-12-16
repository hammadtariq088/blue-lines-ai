import type { Express, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { analyticsQuery, conversationAction, conversationsQuery, detailQuery, empty, idSchema, leadAction,
    leadFieldNames, leadForm, leadsQuery, notificationAction, retentionAction } from '@blue-lines/shared';
import { HttpError } from './http-error.js';

export function csvCell(value: unknown) {
    let cell = value == null ? '' : String(value);
    if (/^[\s\p{Cc}\p{Cf}]*[=+@-]|^[\t\r\n]/u.test(cell)) cell = "'" + cell;
    return '"' + cell.replaceAll('"', '""') + '"';
}

export function registerSupport(app: Express) {
    const path = '/api/support/:organizationId';
    const rpc = async (res: Response, name: string, args: Record<string, unknown>) => {
        const db = res.locals.context.db as SupabaseClient;
        const { data, error } = await db.rpc(name, args);
        if (!error) return data;
        if (error.code === '42501') throw new HttpError(403, 'You do not have access to this workspace action');
        if (error.code === 'P0002') throw new HttpError(404, 'Record unavailable');
        if (error.code === '55P03') throw new HttpError(409, 'The conversation changed. Refresh and try again.');
        if (error.code === '54000') throw new HttpError(422, 'The export exceeds its record limit.');
        if (error.code === '22023') throw new HttpError(400, 'Check the values and try again');
        throw new HttpError(503, 'Workspace records are temporarily unavailable');
    };
    const tenantFor = (params: Record<string, string | string[]>) => idSchema.parse(params.organizationId);

    app.get(path + '/configuration', async (req, res) => {
        empty.parse(req.query);
        res.json({ data: await rpc(res, 'support_configuration', { tenant: tenantFor(req.params) }) });
    });
    app.get(path + '/chatbots/:id/lead-form', async (req, res) => {
        empty.parse(req.query);
        res.json({ data: await rpc(res, 'support_configuration', { tenant: tenantFor(req.params), bot: idSchema.parse(req.params.id) }) });
    });
    app.patch(path + '/chatbots/:id/lead-form', async (req, res) => {
        res.json({ data: await rpc(res, 'support_configuration', { tenant: tenantFor(req.params),
            bot: idSchema.parse(req.params.id), form: leadForm.parse(req.body) }) });
    });
    app.get(path + '/conversations', async (req, res) => {
        res.json({ data: await rpc(res, 'support_inbox', { tenant: tenantFor(req.params), filters: conversationsQuery.parse(req.query) }) });
    });
    app.get(path + '/conversations/:id/export', async (req, res) => {
        const data = await rpc(res, 'support_conversation', { tenant: tenantFor(req.params), thread: idSchema.parse(req.params.id),
            operation: 'export', payload: detailQuery.parse(req.query) });
        res.attachment('conversation.json').json(data);
    });
    app.get(path + '/conversations/:id', async (req, res) => {
        res.json({ data: await rpc(res, 'support_conversation', { tenant: tenantFor(req.params), thread: idSchema.parse(req.params.id),
            operation: 'read', payload: detailQuery.parse(req.query) }) });
    });
    app.patch(path + '/conversations/:id', async (req, res) => {
        res.json({ data: await rpc(res, 'support_conversation', { tenant: tenantFor(req.params), thread: idSchema.parse(req.params.id),
            operation: 'write', payload: { ...detailQuery.parse(req.query), ...conversationAction.parse(req.body) } }) });
    });
    app.get(path + '/leads', async (req, res) => {
        res.json({ data: await rpc(res, 'support_leads', { tenant: tenantFor(req.params), filters: leadsQuery.parse(req.query) }) });
    });
    app.get(path + '/leads/export', async (req, res) => {
        const rows = await rpc(res, 'support_leads', { tenant: tenantFor(req.params), filters: leadsQuery.parse(req.query), exporting: true });
        const columns = ['id', 'website_id', 'chatbot_id', 'conversation_id', 'name', 'email', 'stage', 'priority',
            'assigned_to', 'created_at', 'follow_up_at', 'source'];
        const extra = leadFieldNames.filter(key => key !== 'fullName' && key !== 'email');
        const lines = [[...columns, ...extra].map(csvCell).join(',')];
        for (const row of rows) lines.push([...columns.map(key => row[key]), ...extra.map(key => row.fields?.[key])].map(csvCell).join(','));
        res.type('text/csv').attachment('leads.csv').send(lines.join('\r\n') + '\r\n');
    });
    app.get(path + '/leads/:id', async (req, res) => {
        res.json({ data: await rpc(res, 'support_lead', { tenant: tenantFor(req.params), lead: idSchema.parse(req.params.id),
            operation: 'read', payload: detailQuery.parse(req.query) }) });
    });
    app.patch(path + '/leads/:id', async (req, res) => {
        res.json({ data: await rpc(res, 'support_lead', { tenant: tenantFor(req.params), lead: idSchema.parse(req.params.id),
            operation: 'write', payload: { ...detailQuery.parse(req.query), ...leadAction.parse(req.body) } }) });
    });
    app.get(path + '/analytics', async (req, res) => {
        res.json({ data: await rpc(res, 'support_analytics', { tenant: tenantFor(req.params), filters: analyticsQuery.parse(req.query) }) });
    });
    app.get(path + '/usage', async (req, res) => {
        res.json({ data: await rpc(res, 'support_usage', { tenant: tenantFor(req.params), filters: analyticsQuery.parse(req.query) }) });
    });
    app.get(path + '/notifications', async (req, res) => {
        empty.parse(req.query);
        res.json({ data: await rpc(res, 'support_notifications', { tenant: tenantFor(req.params) }) });
    });
    app.patch(path + '/notifications', async (req, res) => {
        res.json({ data: await rpc(res, 'support_notifications', { tenant: tenantFor(req.params), payload: notificationAction.parse(req.body) }) });
    });
    app.post(path + '/retention', async (req, res) => {
        const body = retentionAction.parse(req.body);
        res.json({ data: await rpc(res, 'support_retention', { tenant: tenantFor(req.params), resource: body.resource, before_day: body.before }) });
    });
}
