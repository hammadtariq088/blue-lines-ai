'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useWorkspace } from './workspace-context';
import { Button } from './ui/button';
import { LoadError, Skeleton } from './dashboard-ui';

export const selectStyle = 'w-full rounded-lg border border-input bg-background px-2.5 py-2 text-sm';
export const inputStyle = selectStyle + ' min-w-0';
export const quiet = 'text-sm text-muted-foreground';
export const caption = 'text-xs font-medium text-muted-foreground';
export const display = (value: string) => value.replaceAll('_', ' ').replace(/\b[a-z]/g, c => c.toUpperCase());
export const dateTime = (value?: string | null) => value ? new Date(value).toLocaleString() : '—';
export const tagsFrom = (value: string) => [...new Set(value.split(',').map(tag => tag.trim()).filter(Boolean))];
export const supportPath = (organizationId: string) => '/support/' + organizationId;
export function query(values: Record<string, string | number | undefined>) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) if (value !== '' && value !== undefined) search.set(key, String(value));
    return search.size ? '?' + search.toString() : '';
}
export function patch<T>(path: string, body: unknown) {
    return api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
}
export type Agent = { id: string; name: string | null; role: string };
export type Configuration = { canManage: boolean; userId: string; agents: Agent[]; bots: { id: string; name: string; site: string }[] };
export type SocketScope = { base: string; website?: string; config: Configuration };
export type ActivityRow = { id: string; kind: string; created_at: string; actor_id: string | null;
    detail: { note?: string; agent?: string | null; stage?: string; status?: string; previous?: string } };
export const agentName = (agents: Agent[], id: string | null) =>
    id ? agents.find(agent => agent.id === id)?.name || 'Agent ' + id.slice(0, 8) : 'Unassigned';

export function useDebouncedSearch(value: string) {
    const [search, setSearch] = useState(value);
    useEffect(() => {
        const timeout = setTimeout(() => setSearch(value.trim()), 250);
        return () => clearTimeout(timeout);
    }, [value]);
    return search;
}

export function useStaffData<T>(path: string, every = 0) {
    const [revision, setRevision] = useState(0);
    const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
    useEffect(() => {
        if (!path) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function load() {
            try {
                const data = await api<T>(path, { signal: controller.signal });
                if (!controller.signal.aborted) setResult({ path, data });
            } catch (cause) {
                if (!controller.signal.aborted) {
                    const error = (cause as Error).message;
                    setResult(previous => ({ path, error, data: previous?.path === path ? previous.data : undefined }));
                }
            } finally {
                if (!controller.signal.aborted && every > 0) timer = setTimeout(poll, every);
            }
        }
        function poll() {
            if (document.visibilityState === 'visible') void load();
            else if (!controller.signal.aborted) timer = setTimeout(poll, every);
        }
        void load();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [path, every, revision]);
    return { data: result?.path === path ? result?.data : undefined, error: result?.path === path ? result?.error : undefined,
        refresh: () => setRevision(value => value + 1) };
}

export function StaffScope({ children }: { children: (scope: SocketScope) => React.ReactNode }) {
    const { organizationId, website, organizationLoading } = useWorkspace();
    const base = organizationId ? supportPath(organizationId) : '';
    const config = useStaffData<Configuration>(base ? base + '/configuration' : '');
    if (config.error) return <LoadError message={config.error} retry={config.refresh}/>;
    if (organizationLoading || (base && !config.data)) return <Skeleton/>;
    if (!config.data) return <p className={quiet}>Select an organization to continue.</p>;
    return children({ base, website: website?.id, config: config.data });
}

export function Select({ label, value, change, options, placeholder }: { label: string; value: string; change: (value: string) => void;
    options: readonly (string | { id: string; name: string })[]; placeholder?: string }) {
    return <label className="min-w-0 space-y-1"><span className={caption}>{label}</span>
        <select className={selectStyle} value={value} onChange={event => change(event.target.value)}>
            {placeholder && <option value="">{placeholder}</option>}
            {options.map(option => typeof option === 'string'
                ? <option key={option} value={option}>{display(option)}</option>
                : <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
    </label>;
}
export const botOptions = (config: Configuration, site?: string) => config.bots.filter(bot => !site || bot.site === site);
export const agentOptions = (config: Configuration) => config.agents.map(agent => ({ id: agent.id, name: agentName(config.agents, agent.id) }));

export function Pager({ page, change, more }: { page: number; change: (value: number) => void; more: boolean }) {
    return <div className="flex items-center justify-between gap-3 text-sm">
        <Button type="button" variant="outline" size="sm" disabled={!page} onClick={() => change(page - 1)}>Previous</Button>
        <span>Page {page + 1}</span>
        <Button type="button" variant="outline" size="sm" disabled={!more} onClick={() => change(page + 1)}>Next</Button>
    </div>;
}
export function ActivityList({ items, agents }: { items: ActivityRow[]; agents: Agent[] }) {
    return <ol className="space-y-3 text-sm">
        {!items.length && <li className={quiet}>No activity recorded.</li>}
        {items.map(a => <li className="border-s-2 border-primary/20 ps-3" key={a.id}>
            <p className="font-medium">{display(a.kind)}
                {a.detail.status && ' · ' + display(a.detail.status)}
                {a.detail.stage && ' · ' + display(a.detail.stage)}
                {a.detail.agent !== undefined && ' · ' + agentName(agents, a.detail.agent)}</p>
            {a.detail.note && <p className="whitespace-pre-wrap break-words">{a.detail.note}</p>}
            <p className={caption}>{dateTime(a.created_at)}{a.actor_id && ' · ' + agentName(agents, a.actor_id)}</p>
        </li>)}
    </ol>;
}
