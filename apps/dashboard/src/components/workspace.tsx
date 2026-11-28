'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Building2, Globe2, Plus, Pencil, Trash2, Search } from 'lucide-react';
import type { Organization, Website } from '@blue-lines/shared';
import { api } from '@/lib/api';
import { directoryPage } from '@/lib/dashboard-data';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Empty, LoadError, PageHeading, Skeleton, panel } from './dashboard-ui';
import { useWorkspace } from './workspace-context';

type Row = Organization | Website;
type Action = { kind: 'create' } | { kind: 'edit' | 'delete'; row: Row };
const isWebsite = (row: Row): row is Website => 'url' in row;

function Directory({ view }: { view: 'organizations' | 'websites' }) {
    const w = useWorkspace();
    const [query, setQuery] = useState('');
    const [sort, setSort] = useState('newest');
    const [filter, setFilter] = useState('all');
    const [page, setPage] = useState(1);
    const [action, setAction] = useState<Action>();
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const modal = useRef<HTMLDialogElement>(null);
    const website = view === 'websites';
    const noun = website ? 'website' : 'organization';
    const rows: Row[] = website ? (w.website ? [w.website] : w.websites) : w.organizations;
    const loading = w.organizationLoading || (website && w.websiteLoading);
    const loadError = w.organizationError || (website ? w.websiteError : '');
    const q = query.trim().toLowerCase();
    useEffect(() => {
        if (action && !modal.current?.open) modal.current?.showModal();
    }, [action]);

    const { visible, total, current, pages, offset } = directoryPage(rows, {
        query, sort, filter, organizationId: w.organizationId, page,
    });

    function open(next: Action) {
        setAction(next);
        setError('');
        setNotice('');
    }

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!action || busy || (website && !w.organizationId)) return;
        const form = new FormData(event.currentTarget);
        const body = website ? { name: form.get('name'), url: form.get('url') } : { name: form.get('name') };
        const base = website ? `/organizations/${w.organizationId}/websites` : '/organizations';
        const path = action.kind === 'create' ? base : `${base}/${action.row.id}`;
        const method = action.kind === 'create' ? 'POST' : action.kind === 'edit' ? 'PATCH' : 'DELETE';
        setBusy(true);
        setError('');
        try {
            await api(path, { method, ...(method === 'DELETE' ? {} : { body: JSON.stringify(body) }) });
            if (website) {
                if (action.kind === 'create' || (action.kind === 'delete' && action.row.id === w.website?.id)) w.chooseWebsite('');
                w.reloadWebsites();
            } else w.reloadOrganizations();
            modal.current?.close();
            setNotice(method === 'DELETE' ? 'Record deleted.' : 'Changes saved.');
            if (action.kind === 'create') { setPage(1); setQuery(''); setFilter('all'); }
        } catch (error) {
            setError(error instanceof Error ? error.message : 'Unable to save changes.');
        } finally {
            setBusy(false);
        }
    }
    const editing = action?.kind === 'edit' ? action.row : undefined;
    const deleting = action?.kind === 'delete';
    const Icon = website ? Globe2 : Building2;
    return <>
        <PageHeading title={website ? 'Websites' : 'Organizations'} description={website ? 'Register and manage the websites in your selected organization.' : 'Manage the organizations you can access.'}
            action={<Button disabled={loading || Boolean(loadError) || (website && !w.organizationId)} onClick={() => open({ kind: 'create' })}><Plus size={17}/>Add {noun}</Button>}/>
        {notice && <p role="status" className="mb-4 text-sm font-medium">{notice}</p>}
        {loadError ? <LoadError message={loadError} retry={w.organizationError ? w.reloadOrganizations : w.reloadWebsites}/> : loading ? <Skeleton/> : <>
            <div className="mb-5 flex flex-wrap items-center gap-3">
                <label className="relative min-w-0 flex-1 sm:max-w-sm"><span className="sr-only">Search {view}</span><Search size={17} aria-hidden="true" className="absolute left-3 top-3.5 text-muted-foreground"/>
                    <Input type="search" value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} placeholder={`Search ${view}`} className="bg-card pl-10"/>
                </label>
                <label className="scope-select bg-card"><span className="sr-only">Sort {view}</span><select value={sort} onChange={e => { setSort(e.target.value); setPage(1); }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="name">Name A–Z</option></select></label>
                <label className="scope-select bg-card"><span className="sr-only">Filter {view}</span><select value={filter} onChange={e => { setFilter(e.target.value); setPage(1); }}>
                    <option value="all">{website ? 'All protocols' : 'All organizations'}</option>
                    {website ? <><option value="https">HTTPS</option><option value="http">HTTP</option></> : <option value="active">Active organization</option>}
                </select></label>
                {website && w.website && <Button variant="outline" onClick={() => w.chooseWebsite('')}>Show all websites</Button>}
            </div>
            {visible.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {visible.map(row => <article key={row.id} className={`${panel} min-w-0 p-5`}>
                    <div className="mb-4 flex items-start justify-between gap-2"><span className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary"><Icon size={19} aria-hidden="true"/></span>
                        {isWebsite(row) && <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 dark:bg-blue-950 dark:text-blue-200">Registered</span>}
                    </div>
                    <h2 className="break-words font-semibold">{row.name}</h2>
                    {isWebsite(row) && <p className="mt-1 break-all text-sm text-muted-foreground">{row.url}</p>}
                    <p className="mt-2 text-xs text-muted-foreground">Added {new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(row.created_at))}</p>
                    <div className="mt-4 flex flex-wrap items-center gap-1 border-t border-border pt-3">
                        {!isWebsite(row) && <Button asChild variant="ghost" className="px-2" onClick={() => w.chooseOrganization(row.id)}><Link href="/websites">View websites</Link></Button>}
                        <Button variant="ghost" className="px-2" aria-label={`Edit ${row.name}`} onClick={() => open({ kind: 'edit', row })}><Pencil size={16}/>Edit</Button>
                        <Button variant="ghost" className="px-2" aria-label={`Delete ${row.name}`} onClick={() => open({ kind: 'delete', row })}><Trash2 size={16}/></Button>
                    </div>
                </article>)}
            </div> : <div className={panel}><Empty icon={Icon} title={q || filter !== 'all' ? 'No matching records' : website && !w.organizationId ? 'Choose an organization' : `No ${view} yet`}
                description={q || filter !== 'all' ? 'Adjust the search or reset the filter.' : website && !w.organizationId ? 'Create an organization before registering a website.' : `Add a ${noun} to get started.`}/></div>}
            {total > 0 && <nav aria-label={`${view} pagination`} className="mt-5 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">Showing {offset + 1}–{offset + visible.length} of {total}{rows.length === 100 ? ' loaded records' : ''}</p>
                <div className="flex items-center gap-2"><Button variant="outline" disabled={current <= 1} onClick={() => setPage(current - 1)}>Previous</Button><span className="text-sm" aria-live="polite">{current} / {pages}</span><Button variant="outline" disabled={current >= pages} onClick={() => setPage(current + 1)}>Next</Button></div>
            </nav>}
            {website && <p className="mt-4 text-xs text-muted-foreground">Registered websites are saved in this directory. Registration does not verify a connection.</p>}
        </>}
        <dialog ref={modal} aria-labelledby="record-dialog-title" onClose={() => setAction(undefined)} onCancel={e => { if (busy) e.preventDefault(); }}
            className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-2xl border border-border bg-card p-6 text-foreground shadow-xl backdrop:bg-black/50">
            {action && <form key={action.kind === 'create' ? 'create' : `${action.kind}-${action.row.id}`} onSubmit={submit} className="space-y-4">
                <h2 id="record-dialog-title" className="text-xl font-semibold">{deleting ? `Delete ${action.row.name}?` : `${editing ? 'Edit' : 'Add'} ${noun}`}</h2>
                {deleting ? <p className="text-sm text-muted-foreground">This permanently deletes the {noun} and its dependent data.</p> : <>
                    <label className="block text-sm font-medium">Name<Input name="name" defaultValue={editing?.name ?? ''} minLength={2} maxLength={120} required className="mt-2"/></label>
                    {website && <label className="block text-sm font-medium">Website URL<Input name="url" type="url" defaultValue={editing && isWebsite(editing) ? editing.url : ''} required maxLength={2048} placeholder="https://example.com/" className="mt-2"/></label>}
                </>}
                {error && <LoadError message={error}/>}
                <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => modal.current?.close()}>Cancel</Button>
                    <Button variant={deleting ? 'destructive' : 'default'} disabled={busy}>{busy ? 'Saving…' : deleting ? 'Delete permanently' : 'Save'}</Button></div>
            </form>}
        </dialog>
    </>;
}

export function Workspace({ view }: { view: 'organizations' | 'websites' }) {
    const w = useWorkspace();
    return <Directory key={view === 'websites' ? w.organizationId : view} view={view}/>;
}
