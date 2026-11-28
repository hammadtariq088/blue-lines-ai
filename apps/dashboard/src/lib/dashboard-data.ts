import type { Organization, Website } from '@blue-lines/shared';

export function registrationMonths(sites: Pick<Website, 'created_at'>[], now: Date) {
    const monthLabel = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
    const counts = new Map<string, number>();
    for (const site of sites) {
        const date = new Date(site.created_at);
        if (!Number.isFinite(date.getTime())) continue;
        const key = date.toISOString().slice(0, 7);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from({ length: 6 }, (_, index) => {
        const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1));
        const key = date.toISOString().slice(0, 7);
        return { key, label: monthLabel.format(date), count: counts.get(key) ?? 0 };
    });
}

export function websiteScope(sites: Website[], organizationId: string, websiteId: string) {
    const rows = sites.filter(site => site.organization_id === organizationId);
    const website = rows.find(site => site.id === websiteId);
    return { rows, website };
}

type DirectoryRow = Organization | Website;

export function directoryPage(
    rows: DirectoryRow[],
    options: { query: string; filter: string; sort: string; organizationId: string; page: number },
) {
    const query = options.query.trim().toLowerCase();
    const pageSize = 6;
    const matching = rows.filter(row => {
        const url = 'url' in row ? row.url : '';
        const matchesFilter = options.filter === 'all' || (url
            ? url.toLowerCase().startsWith(options.filter + ':')
            : row.id === options.organizationId);
        return matchesFilter && `${row.name} ${url}`.toLowerCase().includes(query);
    }).sort((a, b) => {
        if (options.sort === 'name') return a.name.localeCompare(b.name);
        return options.sort === 'oldest'
            ? a.created_at.localeCompare(b.created_at)
            : b.created_at.localeCompare(a.created_at);
    });
    const pages = Math.max(1, Math.ceil(matching.length / pageSize));
    const current = Math.min(options.page, pages);
    const offset = (current - 1) * pageSize;
    return { visible: matching.slice(offset, offset + pageSize), total: matching.length, current, pages, offset };
}
