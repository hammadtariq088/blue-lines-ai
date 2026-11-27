'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Building2, Globe2, Bot, Plus, Pencil, Trash2, RefreshCw } from 'lucide-react';
import type { Organization, Website } from '@blue-lines/shared';
import { api } from '@/lib/api';
import { Button } from './ui/button';
import { Input } from './ui/input';
const card = 'rounded-2xl border border-border bg-card p-6';
export function Workspace({ view }: {
    view: 'dashboard' | 'organizations' | 'websites';
}) {
    const [orgs, setOrgs] = useState<Organization[]>([]);
    const [selected, setSelected] = useState('');
    const [sites, setSites] = useState<Website[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [editing, setEditing] = useState<Organization | Website | null>(null);
    const [showForm, setShowForm] = useState(false);
    const [deleting, setDeleting] = useState<Organization | Website | null>(null);
    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const data = await api<Organization[]>('/organizations');
            setOrgs(data);
            setSelected(current => data.some(o => o.id === current) ? current : data[0]?.id ?? '');
        }
        catch (e) {
            setError(e instanceof Error ? e.message : 'Unable to load workspace');
        }
        finally {
            setLoading(false);
        }
    }, []);
    useEffect(() => { void load(); }, [load]);
    const [siteLoading, setSiteLoading] = useState(false);
    const loadSites = useCallback(async () => {
        if (!selected) {
            setSites([]);
            return;
        }
        setSiteLoading(true);
        try {
            setSites(await api<Website[]>(`/organizations/${selected}/websites`));
        }
        catch (e) {
            setSites([]);
            setError(e instanceof Error ? e.message : 'Unable to load websites');
        }
        finally {
            setSiteLoading(false);
        }
    }, [selected]);
    useEffect(() => {
        let active = true;
        setSites([]);
        if (!selected)
            return;
        setSiteLoading(true);
        api<Website[]>(`/organizations/${selected}/websites`).then(data => {
            if (active)
                setSites(data);
        }).catch(e => {
            if (active)
                setError(e instanceof Error ? e.message : 'Unable to load websites');
        }).finally(() => {
            if (active)
                setSiteLoading(false);
        });
        return () => { active = false; };
    }, [selected]);
    async function save(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const body = view === 'organizations' ? { name: form.get('name') } : { name: form.get('name'), url: form.get('url') };
        setBusy(true);
        setError('');
        try {
            const base = view === 'organizations' ? '/organizations' : `/organizations/${selected}/websites`;
            await api(base + (editing ? `/${editing.id}` : ''), { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(body) });
            setShowForm(false);
            setEditing(null);
            setNotice('Changes saved.');
            if (view === 'organizations')
                await load();
            else
                await loadSites();
        }
        catch (e) {
            setError(e instanceof Error ? e.message : 'Unable to save');
        }
        finally {
            setBusy(false);
        }
    }
    async function remove() {
        if (!deleting)
            return;
        setBusy(true);
        setError('');
        try {
            const base = view === 'organizations' ? '/organizations' : `/organizations/${selected}/websites`;
            await api(`${base}/${deleting.id}`, { method: 'DELETE' });
            setDeleting(null);
            setNotice('Record deleted.');
            if (view === 'organizations')
                await load();
            else
                await loadSites();
        }
        catch (e) {
            setError(e instanceof Error ? e.message : 'Unable to delete');
        }
        finally {
            setBusy(false);
        }
    }
    const title = view === 'dashboard' ? 'Workspace overview' : view === 'organizations' ? 'Organizations' : 'Websites';
    return <><div className='flex flex-wrap items-start justify-between gap-4 mb-8'><div><p className='text-primary text-sm font-semibold mb-2'>BLUE LINES AI</p><h1 className='text-3xl font-bold tracking-tight'>{title}</h1><p className='mt-3 text-muted-foreground'>{view === 'dashboard' ? 'Bring every business into one connected workspace.' : view === 'organizations' ? 'Separate workspaces. Clear ownership. Room to grow.' : 'Manage the websites that belong to your organization.'}</p></div>{view !== 'dashboard' && <Button disabled={loading || (view === 'websites' && !selected)} onClick={() => { setEditing(null); setShowForm(true); }}><Plus size={17}/>Add {view === 'organizations' ? 'organization' : 'website'}</Button>}</div>
 {error && <div role='alert' className='mb-5 rounded-xl border border-red-400 p-4 text-red-600'>{error} <Button variant='ghost' onClick={() => { void load(); void loadSites(); }}><RefreshCw size={15}/>Retry</Button></div>}{notice && <p role='status' className='mb-4 text-sm'>{notice}</p>}
 {view !== 'organizations' && orgs.length > 0 && <label className='block text-sm font-medium mb-7'>Active organization<select value={selected} onChange={e => { setSelected(e.target.value); setShowForm(false); setDeleting(null); }} className='block mt-2 rounded-lg bg-card border border-border p-3 min-w-60 max-w-full'>{orgs.map(o => <option value={o.id} key={o.id}>{o.name}</option>)}</select></label>}
 {view === 'dashboard' && <><section className='grid md:grid-cols-3 gap-5 mb-8'>{[{ label: 'Organizations', value: loading ? '…' : orgs.length, icon: Building2, note: 'Workspaces you can access' }, { label: 'Websites', value: siteLoading ? '…' : sites.length, icon: Globe2, note: 'In the active organization' }, { label: 'AI deployment', value: 'Coming next', icon: Bot, note: 'Reserved for a future phase' }].map(s => <div className={card} key={s.label}><div className='flex justify-between text-muted-foreground'><span className='text-sm'>{s.label}</span><s.icon size={20}/></div><p className='text-3xl font-bold my-4'>{s.value}</p><p className='text-sm text-muted-foreground'>{s.note}</p></div>)}</section><section className='rounded-2xl bg-[#143b86] text-white p-8 mb-8'><p className='text-blue-200 text-sm mb-3'>BUILD YOUR FOUNDATION</p><h2 className='text-2xl font-semibold'>Your next great conversation starts here.</h2><p className='text-blue-100 my-4 max-w-xl'>Create an organization and register its websites. Your workspace will be ready for knowledge sources and chatbot configuration in the next phase.</p><Button asChild className='bg-white text-[#143b86] hover:bg-blue-50'><Link href='/organizations'>Manage organizations</Link></Button></section><h2 className='text-xl font-semibold mb-4'>Website directory</h2></>}
 {showForm && <section className={`${card} mb-6`}><h2 className='text-lg font-semibold mb-4'>{editing ? 'Edit' : 'Add'} {view === 'organizations' ? 'organization' : 'website'}</h2><form key={editing?.id ?? 'new'} onSubmit={save} className='space-y-4 max-w-xl'><label className='block text-sm'>Name<Input name='name' defaultValue={editing?.name} minLength={2} maxLength={120} required className='mt-2'/></label>{view === 'websites' && <label className='block text-sm'>Website URL<Input name='url' type='url' defaultValue={editing && 'url' in editing ? editing.url : ''} required maxLength={2048} placeholder='https://example.com/' className='mt-2'/></label>}<div className='flex gap-3'><Button disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button><Button type='button' variant='outline' disabled={busy} onClick={() => setShowForm(false)}>Cancel</Button></div></form></section>}
 {deleting && <section role='alertdialog' aria-labelledby='delete-title' className={`${card} mb-6 border-red-400`}><h2 id='delete-title' className='font-semibold'>Delete {deleting.name}?</h2><p className='my-3 text-muted-foreground'>This permanently deletes this record and its dependent data.</p><div className='flex gap-3'><Button variant='destructive' disabled={busy} onClick={remove}>Delete permanently</Button><Button variant='outline' disabled={busy} onClick={() => setDeleting(null)}>Cancel</Button></div></section>}
 {loading || siteLoading && view !== 'organizations' ? <p role='status' className={card}>Loading your workspace…</p> : <section className={card}>{(view === 'organizations' ? orgs : sites).length === 0 ? <div className='text-center py-10'><Globe2 className='mx-auto text-primary mb-4' size={32}/><h2 className='text-xl font-semibold'>{view === 'organizations' ? 'Create your first organization' : !selected ? 'Start with an organization' : 'No websites yet'}</h2><p className='text-muted-foreground mt-3'>{view === 'organizations' ? 'Each organization has its own members and data.' : 'Add your WordPress websites to build your directory.'}</p>{view !== 'organizations' && <Button asChild variant='outline' className='mt-5'><Link href={selected ? '/websites' : '/organizations'}>{selected ? 'Manage websites' : 'Create organization'}</Link></Button>}</div> : <div className='divide-y divide-border'>{(view === 'organizations' ? orgs : sites).map(record => <article key={record.id} className='py-4 first:pt-0 last:pb-0 flex flex-wrap gap-4 items-center'><span className='rounded-xl bg-primary/10 text-primary p-3'>{view === 'organizations' ? <Building2 size={21}/> : <Globe2 size={21}/>}</span><div className='min-w-0 flex-1'><h3 className='font-semibold'>{record.name}</h3><p className='text-sm text-muted-foreground mt-1 break-all'>{'url' in record && typeof record.url === 'string' ? record.url : 'Organization workspace'}</p></div>{view !== 'dashboard' ? <div className='flex gap-1'><Button variant='ghost' aria-label={`Edit ${record.name}`} onClick={() => { setEditing(record); setShowForm(true); }}><Pencil size={17}/></Button><Button variant='ghost' aria-label={`Delete ${record.name}`} onClick={() => setDeleting(record)}><Trash2 size={17}/></Button></div> : <span className='text-sm bg-muted rounded-full px-3 py-1'>Registered</span>}</article>)}</div>}</section>}
 <p className='mt-5 text-sm text-muted-foreground'>Lists show up to 100 records. Website registration does not install or connect a chatbot.</p></>;
}
