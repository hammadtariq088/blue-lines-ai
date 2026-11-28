import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { config, proxy } from '../../dashboard/src/proxy';
import { navigation } from '../../dashboard/src/components/navigation';
import { directoryPage, registrationMonths, websiteScope } from '../../dashboard/src/lib/dashboard-data';

afterEach(() => vi.unstubAllEnvs());

describe('workspace route and website scoping', () => {
    it('protects every navigation destination and redirects unauthenticated requests', async () => {
        vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://test.example.invalid');
        vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'not-a-real-public-key-fixture');
        vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://localhost:4000');
        expect(config.matcher).toEqual(navigation.map(item => `${item.href}/:path*`));
        for (const { href } of navigation) {
            const response = await proxy(new NextRequest(`http://localhost:3000${href}`));
            expect(response.status).toBe(307);
            expect(new URL(response.headers.get('location')!).pathname).toBe('/login');
        }
    });

    it('drops a previously selected website and any stale rows after an organization switch', () => {
        const makeWebsite = (id: string, organization_id: string) => ({
            id, organization_id, name: id, url: 'https://example.invalid', created_at: '2026-11-01',
        });
        const siteA = makeWebsite('site-a', 'org-a');
        const siteB = makeWebsite('site-b', 'org-b');
        expect(websiteScope([siteA], 'org-a', 'site-a')).toEqual({ rows: [siteA], website: siteA });
        expect(websiteScope([siteA], 'org-b', 'site-a')).toEqual({ rows: [], website: undefined });
        expect(websiteScope([siteA, siteB], 'org-b', 'site-a')).toEqual({ rows: [siteB], website: undefined });
    });

    it('filters and searches before paginating and clamps a stale page after deletion', () => {
        const rows = Array.from({ length: 8 }, (_, i) => ({
            id: String(i), organization_id: 'org', name: `Site ${i}`,
            url: i === 7 ? 'http://example.invalid' : 'https://example.invalid',
            created_at: '2026-11-01',
        }));
        const options = { query: ' SITE ', filter: 'https', sort: 'name', organizationId: 'org', page: 2 };
        expect(directoryPage(rows, options)).toMatchObject({ total: 7, current: 2, pages: 2 });
        expect(directoryPage(rows, options).visible.map(row => row.id)).toEqual(['6']);
        expect(directoryPage(rows.filter(row => row.id !== '6'), options)).toMatchObject({ total: 6, current: 1, pages: 1 });
    });

    it('uses only actual website creation dates and rolls over the year in UTC', () => {
        const data = registrationMonths([
            { created_at: '2025-12-31T22:00:00Z' },
            { created_at: '2026-01-01T00:05:00+02:00' },
            { created_at: '2026-01-18T12:00:00Z' },
            { created_at: '2025-05-01T00:00:00Z' },
        ], new Date('2026-01-31T12:00:00Z'));
        expect(data.map(month => month.key)).toEqual(['2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01']);
        expect(data.map(month => month.count)).toEqual([0, 0, 0, 0, 2, 1]);
    });
});
