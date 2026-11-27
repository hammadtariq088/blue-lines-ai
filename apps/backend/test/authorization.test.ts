import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp, HttpError } from '../src/app.js';
import type { SupabaseClient } from '@supabase/supabase-js';
const orgA = '11111111-1111-4111-8111-111111111111';
const orgB = '22222222-2222-4222-8222-222222222222';
const siteB = '33333333-3333-4333-8333-333333333333';
const env = { NODE_ENV: 'test' as const, PORT: 4000, SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'test-public-key-not-a-real-key', CORS_ORIGINS: ['http://localhost:3000'] };
function fixture(role = 'organization_owner', admin = false) {
    const filters: Record<string, unknown>[] = [];
    const db = { from: vi.fn((table: string) => { const where: Record<string, unknown> = {}; filters.push(where); const result = () => ({ error: null, data: table === 'profiles' ? { platform_role: admin ? 'platform_admin' : null } : table === 'organization_members' ? (where.organization_id === orgA ? { role } : null) : table === 'websites' ? (where.organization_id === orgB && where.id === siteB ? { id: siteB, organization_id: orgB } : null) : null }); const chain = { select: vi.fn(() => chain), eq: vi.fn((k: string, v: unknown) => { where[k] = v; return chain; }), update: vi.fn(() => chain), delete: vi.fn(() => chain), maybeSingle: vi.fn(async () => result()) }; return chain; }) } as unknown as SupabaseClient;
    const auth = vi.fn(async (token: string) => {
        if (token !== 'valid')
            throw new HttpError(401, 'Invalid or expired token');
        return { db, userId: 'user-a' };
    });
    return { app: createApp(env, auth), db, filters, auth };
}
describe('API tenant authorization', () => {
    it('serves health without authentication', async () => { expect((await request(fixture().app).get('/health')).status).toBe(200); });
    it('rejects absent and invalid bearer tokens', async () => { const { app } = fixture(); expect((await request(app).get('/api/organizations')).status).toBe(401); expect((await request(app).get('/api/organizations').set('Authorization', 'Bearer invalid')).status).toBe(401); });
    it('denies nonmembers before touching website data', async () => { const { app, db } = fixture(); expect((await request(app).get(`/api/organizations/${orgB}/websites`).set('Authorization', 'Bearer valid')).status).toBe(403); expect(db.from).not.toHaveBeenCalledWith('websites'); });
    it.each(['get', 'patch', 'delete'] as const)('scopes %s by tenant even with a foreign website ID', async (method) => {
        const { app, filters } = fixture();
        const call = request(app)[method](`/api/organizations/${orgA}/websites/${siteB}`).set('Authorization', 'Bearer valid');
        if (method === 'patch')
            call.send({ name: 'Changed' });
        const res = await call;
        expect(res.status).toBe(404);
        expect(filters.at(-1)).toEqual({ organization_id: orgA, id: siteB });
    });
    it('denies support-agent writes', async () => { const { app, db } = fixture('support_agent'); expect((await request(app).post(`/api/organizations/${orgA}/websites`).set('Authorization', 'Bearer valid').send({ name: 'Example', url: 'https://example.com' })).status).toBe(403); expect(db.from).not.toHaveBeenCalledWith('websites'); });
    it('restricts organization deletion to owner', async () => { const { app } = fixture('organization_admin'); expect((await request(app).delete(`/api/organizations/${orgA}`).set('Authorization', 'Bearer valid')).status).toBe(403); });
    it('rejects tenant injection', async () => { const { app } = fixture(); expect((await request(app).patch(`/api/organizations/${orgA}/websites/${siteB}`).set('Authorization', 'Bearer valid').send({ name: 'Changed', organization_id: orgB })).status).toBe(400); });
    it('allows explicit platform administrators to access a foreign tenant', async () => { const { app } = fixture('support_agent', true); expect((await request(app).get(`/api/organizations/${orgB}/websites/${siteB}`).set('Authorization', 'Bearer valid')).status).toBe(200); });
    it('restricts origins and rejects malformed bodies', async () => { const { app } = fixture(); expect((await request(app).get('/health').set('Origin', 'https://untrusted.example')).status).toBe(403); expect((await request(app).post('/api/organizations').set('Authorization', 'Bearer valid').set('Content-Type', 'application/json').send('{')).status).toBe(400); });
    it('rate limits API requests', async () => {
        const { app } = fixture();
        let status = 0;
        for (let i = 0; i < 121; i++)
            status = (await request(app).get('/api/organizations')).status;
        expect(status).toBe(429);
    });
});
