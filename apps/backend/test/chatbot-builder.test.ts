import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { builderDraft, builderPublish, starterDraft, chatbotTemplates } from '@blue-lines/shared';
import { createApp } from '../src/app.js';
import { registerBuilder, verifyBuilderPng } from '../src/builder/routes.js';
import { buildInstructions } from '../src/chat/service.js';

const org = '11111111-1111-4111-8111-111111111111';
const site = '22222222-2222-4222-8222-222222222222';
const bot = '33333333-3333-4333-8333-333333333333';
const root = `/api/organizations/${org}/websites/${site}/builder`;
const draft = starterDraft('Fixture bot', 'example.org');
const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/WZkAAAAASUVORK5CYII=';

function fixture(role = 'organization_owner') {
    const rpc = vi.fn().mockResolvedValue({ error: null, data: { id: bot, revision: 1, status: 'draft' } });
    const db = { rpc, from: (table: string) => {
        const query = { select: () => query, eq: () => query, maybeSingle: () => ({ error: null,
            data: table === 'profiles' ? { platform_role: null } : { role } }) };
        return query;
    } } as unknown as SupabaseClient;
    const app = createApp({
        NODE_ENV: 'test', PORT: 4000, SUPABASE_URL: 'https://supabase.example.invalid',
        SUPABASE_ANON_KEY: 'fixture-public-api-key', CORS_ORIGINS: [],
    }, async () => ({ db, userId: 'fixture-user' }), instance => registerBuilder(instance, false));
    return { app, rpc };
}

async function request(app: ReturnType<typeof createApp>, method: string, path: string, payload?: unknown, signedIn = true) {
    const server = createServer(app);
    let wire = '';
    const socket = new Duplex({
        read() {},
        write(chunk, _encoding, done) { wire += chunk.toString(); done(); },
    });
    Object.assign(socket, { remoteAddress: '127.0.0.1', setTimeout: () => socket });
    const finished = new Promise<void>(resolve => socket.once('finish', resolve));
    const body = payload ? JSON.stringify(payload) : '';
    server.emit('connection', socket);
    socket.push(`${method} ${path} HTTP/1.1\r\nHost: localhost\r\n${signedIn ? 'Authorization: Bearer fixture\r\n' : ''}Connection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    await finished;
    return wire;
}

describe('chatbot builder validation', () => {
    it('separates editable public settings from private instructions and defines four opt-in templates', () => {
        expect(chatbotTemplates.map(row => row.name)).toEqual(['Blue Lines Art', 'Blue Lines Tech', 'Khoshbu', 'Comeraa']);
        const settings = builderDraft.parse({ ...draft, ai: { ...draft.ai, instructions: 'Private instruction' } });
        expect(JSON.stringify(settings.widget)).not.toContain('Private instruction');
        expect(builderDraft.safeParse({ ...draft, widget: { ...draft.widget, script: 'alert(1)' } }).success).toBe(false);
        expect(builderDraft.safeParse({ ...draft, widget: { ...draft.widget, primary: 'url(https://example.org)' } }).success).toBe(false);
        expect(builderDraft.safeParse({ ...draft, widget: { ...draft.widget, privacyUrl: 'javascript:alert(1)' } }).success).toBe(false);
        expect(builderDraft.safeParse({ ...draft, widget: { ...draft.widget, domains: ['*.example.org'] } }).success).toBe(false);
    });
    it('checks PNG media, header, dimensions and size', () => {
        expect(() => verifyBuilderPng(validPng)).not.toThrow();
        expect(() => verifyBuilderPng('data:image/png;base64,PHN2Zy8+')).toThrow('PNG');
        const bytes = Buffer.from(validPng.split(',')[1], 'base64');
        bytes.writeUInt32BE(10000, 16);
        expect(() => verifyBuilderPng('data:image/png;base64,' + bytes.toString('base64'))).toThrow('PNG');
    });
    it('allows incomplete deployment settings in a draft and requires domain and consent before publication', () => {
        const widget = { ...draft.widget, domains: [], leads: { ...draft.widget.leads, enabled: true } };
        const changed = { ...draft, widget };
        expect(builderDraft.safeParse(changed).success).toBe(true);
        expect(builderPublish.safeParse(changed).success).toBe(false);
        expect(builderPublish.safeParse({ ...draft, widget: { ...widget, domains: ['example.org'],
            privacyUrl: 'https://example.org/privacy', leads: { ...widget.leads, consent: 'I agree to be contacted.' } } }).success).toBe(true);
    });
    it('applies saved language and tone without replacing safety policy', () => {
        const text = buildInstructions('Fixture business', 'Use approved source facts.', '', { language: 'ur-Latn', personality: 'friendly' });
        expect(text).toContain('default to Roman Urdu');
        expect(text).toContain('friendly tone');
        expect(text).toContain('No tools are connected');
    });
});

describe('private chatbot builder HTTP routes', () => {
    it('rejects unauthenticated and support-only requests before touching configuration', async () => {
        const owner = fixture();
        const support = fixture('support_agent');
        expect(await request(owner.app, 'GET', root, undefined, false)).toMatch(/^HTTP\/1.1 401/);
        expect(await request(support.app, 'GET', root)).toMatch(/^HTTP\/1.1 403/);
        expect(owner.rpc).not.toHaveBeenCalled();
        expect(support.rpc).not.toHaveBeenCalled();
    });
    it('sends revisions and tenant scope through save and publish as distinct operations', async () => {
        const { app, rpc } = fixture();
        expect(await request(app, 'POST', root, { draft, revision: 0 })).toMatch(/^HTTP\/1.1 201/);
        expect(rpc).toHaveBeenCalledWith('chatbot_builder', {
            tenant: org, site, bot: null, operation: 'save', payload: { draft, revision: 0 },
        });
        expect(await request(app, 'POST', `${root}/${bot}/publish`, { revision: 1 })).toMatch(/^HTTP\/1.1 200/);
        expect(rpc).toHaveBeenLastCalledWith('chatbot_builder', {
            tenant: org, site, bot, operation: 'publish', payload: { revision: 1 },
        });
        rpc.mockResolvedValueOnce({ data: null, error: { code: '40001' } });
        expect(await request(app, 'PATCH', `${root}/${bot}`, { draft, revision: 1 })).toMatch(/^HTTP\/1.1 409/);
    });
    it('does not enable the AI test when listing configurations', async () => {
        const { app, rpc } = fixture();
        rpc.mockResolvedValueOnce({ data: [], error: null });
        const data = await request(app, 'GET', root);
        expect(data).toContain('"liveTesting":false');
        expect(rpc).toHaveBeenCalledOnce();
    });
});
