'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Columns3, Download, List, UsersRound } from 'lucide-react';
import { leadAction, leadFieldLabels, leadFieldNames, leadForm, leadPriorities, leadStages, type LeadAction,
    type LeadFields, type LeadForm } from '@blue-lines/shared';
import { api, apiFetch } from '@/lib/api';
import { Button } from './ui/button';
import { Empty, LoadError, PageHeading, panel } from './dashboard-ui';
import { ActivityList, agentName, agentOptions, botOptions, caption, dateTime, display, inputStyle, Pager, patch,
    query, quiet, Select, StaffScope, tagsFrom, useDebouncedSearch, useStaffData, type ActivityRow, type SocketScope } from './support-common';

type Stage = typeof leadStages[number];
type Lead = { id: string; name: string | null; email: string | null; stage: Stage; priority: typeof leadPriorities[number];
    assigned_to: string | null; created_at: string; follow_up_at: string | null; website_id: string; chatbot_id: string | null;
    conversation_id: string | null; source: string };
type Detail = Lead & { fields: LeadFields; tags: string[]; consent_at: string | null; consent_disclosure: string | null; activity: ActivityRow[] };
const filtersInitial = { search: '', stage: '', priority: '', agent: '', bot: '', from: '', to: '' };
const selectedName = (row: Lead) => row.name || row.email || 'Lead ' + row.id.slice(0, 8);

export function LeadCrm() {
    return <>
        <PageHeading title="Leads" description="Manage contact details, follow-ups, and sales stages."/>
        <StaffScope>{scope => <Pipeline key={scope.base + '/' + scope.website} {...scope}/>}</StaffScope>
    </>;
}

function Pipeline({ base, website, config }: SocketScope) {
    const [filters, setFilters] = useState(filtersInitial);
    const [page, setPage] = useState(0);
    const [view, setView] = useState('table');
    const [selected, setSelected] = useState('');
    const [configure, showConfiguration] = useState(false);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const selectedFromLink = useSearchParams().get('lead');
    useEffect(() => { if (selectedFromLink) setSelected(selectedFromLink); }, [selectedFromLink]);
    const search = useDebouncedSearch(filters.search);
    const suffix = query({ ...filters, search, website, page });
    const list = useStaffData<Lead[]>(base + '/leads' + suffix);
    const rows = list.data?.slice(0, 25) ?? [];
    const dragged = useRef('');
    function filter(key: keyof typeof filters, value: string) {
        setFilters(current => ({ ...current, [key]: value }));
        setPage(0);
        if (key === 'bot') setSelected('');
    }
    async function exportCsv() {
        setError('');
        try {
            const response = await apiFetch(base + '/leads/export' + suffix);
            const url = URL.createObjectURL(await response.blob());
            const a = document.createElement('a');
            a.href = url; a.download = 'leads.csv'; a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (cause) { setError((cause as Error).message); }
    }
    async function move(id: string, stage: Stage) {
        if (saving) return;
        setSaving(true);
        setError('');
        try {
            await patch(base + '/leads/' + id + query({ website, bot: filters.bot }), { action: 'stage', stage });
            list.refresh();
        } catch (cause) { setError((cause as Error).message); }
        finally { setSaving(false); }
    }
    return <div className="space-y-4">
        <div className="flex flex-wrap justify-between gap-2">
            <div role="group" aria-label="Lead view" className="flex gap-2">
                <Button type="button" aria-pressed={view === 'table'} variant={view === 'table' ? 'default' : 'outline'} onClick={() => setView('table')}><List size={16}/>Table</Button>
                <Button type="button" aria-pressed={view === 'kanban'} variant={view === 'kanban' ? 'default' : 'outline'} onClick={() => setView('kanban')}><Columns3 size={16}/>Pipeline</Button>
            </div>
            {config.canManage && <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => showConfiguration(value => !value)} aria-expanded={configure}>Capture settings</Button>
                <Button type="button" variant="outline" onClick={() => void exportCsv()}><Download size={16}/>Export CSV</Button>
            </div>}
        </div>
        {configure && <CaptureSettings base={base} website={website} config={config}/>}
        <section className={panel + ' grid grid-cols-2 gap-3 p-4 md:grid-cols-4'} aria-label="Lead filters">
            <label className="space-y-1"><span className={caption}>Search</span><input className={inputStyle} value={filters.search} maxLength={120}
                onChange={e => filter('search', e.target.value)} placeholder="Name, email, company"/></label>
            <Select label="Chatbot" value={filters.bot} change={value => filter('bot', value)} options={botOptions(config, website)} placeholder="All chatbots"/>
            <Select label="Stage" value={filters.stage} change={value => filter('stage', value)} options={leadStages} placeholder="All stages"/>
            <Select label="Priority" value={filters.priority} change={value => filter('priority', value)} options={leadPriorities} placeholder="Any priority"/>
            <Select label="Assigned agent" value={filters.agent} change={value => filter('agent', value)} options={agentOptions(config)} placeholder="Any agent"/>
            <label className="space-y-1"><span className={caption}>Created from (UTC)</span><input value={filters.from} type="date" className={inputStyle} onChange={e => filter('from', e.target.value)}/></label>
            <label className="space-y-1"><span className={caption}>Created through (UTC)</span><input value={filters.to} type="date" className={inputStyle} onChange={e => filter('to', e.target.value)}/></label>
        </section>
        {(error || list.error) && <LoadError message={error || list.error || ''} retry={list.refresh}/>}
        {!list.data && !list.error && <p role="status" className={quiet}>Loading leads…</p>}
        {list.data?.length === 0 && <section className={panel}><Empty icon={UsersRound} title="No leads in this scope"
            description="Leads appear after a visitor submits the chatbot’s contact form with consent."/></section>}
        {rows.length > 0 && (view === 'table' ? <div className={panel + ' overflow-x-auto'}>
            <table className="w-full min-w-[690px] text-start text-sm">
                <thead className="bg-muted/60 text-left"><tr>{['Lead', 'Stage', 'Priority', 'Assigned to', 'Created', 'Follow-up'].map(label =>
                    <th key={label} scope="col" className="whitespace-nowrap p-3 font-semibold">{label}</th>)}</tr></thead>
                <tbody className="divide-y divide-border">{rows.map(row => <tr key={row.id} className="hover:bg-muted/40">
                    <td className="max-w-56 p-3"><button type="button" className="break-all text-start font-semibold text-primary hover:underline" onClick={() => setSelected(row.id)}>{selectedName(row)}</button>
                        {row.name && row.email && <div className={caption + ' break-all'}>{row.email}</div>}</td>
                    <td className="p-3">{display(row.stage)}</td><td className="p-3">{display(row.priority)}</td>
                    <td className="p-3">{agentName(config.agents, row.assigned_to)}</td><td className="p-3">{dateTime(row.created_at)}</td><td className="p-3">{dateTime(row.follow_up_at)}</td>
                </tr>)}</tbody>
            </table>
        </div> : <div className="overflow-x-auto pb-3" role="region" aria-label="Sales pipeline" tabIndex={0}>
            <div className="grid min-w-[1400px] grid-cols-7 gap-3">
                {leadStages.map(stage => <section key={stage} className="min-h-64 rounded-xl border border-border bg-muted/40 p-3"
                    onDragOver={e => { if (dragged.current) e.preventDefault(); }}
                    onDrop={e => { e.preventDefault(); const lead = rows.find(row => row.id === dragged.current); dragged.current = ''; if (lead && lead.stage !== stage) void move(lead.id, stage); }}>
                    <h2 className="mb-3 font-semibold">{display(stage)}</h2>
                    <ul className="space-y-2">{rows.filter(row => row.stage === stage).map(row => {
                        const movable = !row.assigned_to || row.assigned_to === config.userId || config.canManage;
                        return <li key={row.id} className={panel + ' space-y-2 p-3'} draggable={movable && !saving}
                            onDragStart={e => { dragged.current = row.id; e.dataTransfer.setData('text/plain', row.id); e.dataTransfer.effectAllowed = 'move'; }}
                            onDragEnd={() => { dragged.current = ''; }}>
                            <button className="block break-all text-start text-sm font-semibold text-primary hover:underline" type="button" onClick={() => setSelected(row.id)}>{selectedName(row)}</button>
                            <p className={caption}>{display(row.priority)} · {agentName(config.agents, row.assigned_to)}</p>
                            {movable && <fieldset disabled={saving}><Select label={'Move ' + selectedName(row)} value={row.stage} options={leadStages} change={value => void move(row.id, value as Stage)}/></fieldset>}
                        </li>;
                    })}</ul>
                </section>)}
            </div>
        </div>)}
        {list.data && (page > 0 || list.data.length > 25) && <Pager page={page} change={setPage} more={list.data.length > 25}/>}
        {selected && <LeadDrawer key={selected} id={selected} base={base} website={website} bot={filters.bot} config={config}
            close={() => setSelected('')} refresh={list.refresh}/>}
    </div>;
}

function LeadDrawer({ id, base, website, bot, config, close, refresh }: SocketScope & { id: string; bot: string; close: () => void; refresh: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const path = base + '/leads/' + id + query({ website, bot });
    const result = useStaffData<Detail>(path);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => { dialog.current?.showModal(); }, []);
    const lead = result.data;
    async function act(body: LeadAction) {
        setError('');
        setBusy(true);
        try {
            await patch(path, leadAction.parse(body));
            result.refresh(); refresh();
            if (body.action === 'delete') close();
            return true;
        } catch (cause) { setError(cause instanceof Error && cause.name === 'ZodError' ? 'Check the contact fields and try again.' : (cause as Error).message); return false; }
        finally { setBusy(false); }
    }
    const phone = lead?.fields.whatsapp?.replace(/\D/g, '');
    const email = lead?.email?.replace(/[\r\n]/g, '');
    const canEdit = lead && (!lead.assigned_to || lead.assigned_to === config.userId || config.canManage);
    return <dialog ref={dialog} onClose={close} aria-labelledby="lead-title"
        className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-xl overflow-y-auto border-s border-border bg-card p-5 text-foreground shadow-2xl backdrop:bg-black/50">
        <div className="mb-5 flex items-start justify-between gap-3"><div>
            <h2 id="lead-title" className="text-xl font-semibold">{lead ? selectedName(lead) : 'Lead details'}</h2>
            {lead && <p className={caption}>{display(lead.source)} · {dateTime(lead.created_at)}</p>}
        </div><Button type="button" variant="outline" onClick={() => dialog.current?.close()}>Close</Button></div>
        {(error || result.error) && <LoadError message={error || result.error || ''} retry={result.refresh}/>}
        {lead ? <div className="space-y-5">
            <div className="flex flex-wrap gap-2">
                {email && <Button asChild size="sm" variant="outline"><a href={'mailto:' + encodeURIComponent(email)}>Open email composer</a></Button>}
                {phone && /^\d{7,15}$/.test(phone) && <Button asChild size="sm" variant="outline"><a href={'https://wa.me/' + phone} target="_blank" rel="noopener noreferrer">Open WhatsApp</a></Button>}
                {(email || lead.fields.phone || lead.fields.whatsapp) && <Button type="button" size="sm" variant="outline" onClick={async () => {
                    try { await navigator.clipboard.writeText([lead.name, email, lead.fields.phone, lead.fields.whatsapp].filter(Boolean).join('\n')); setFeedback('Contact details copied.'); }
                    catch { setFeedback('Clipboard unavailable.'); }
                }}>Copy contact</Button>}
                {lead.conversation_id && <Button asChild variant="outline" size="sm"><Link href={'/conversations?conversation=' + lead.conversation_id}>Related conversation</Link></Button>}
            </div>
            <p role="status" className={quiet}>{feedback}</p>
            <dl className="grid grid-cols-2 gap-3 text-sm">
                <div><dt className={caption}>Contact name</dt><dd>{lead.name || '—'}</dd></div>
                <div><dt className={caption}>Email</dt><dd className="break-all">{email || '—'}</dd></div>
                {leadFieldNames.filter(key => !['fullName','email'].includes(key) && lead.fields[key]).map(key =>
                    <div key={key}><dt className={caption}>{leadFieldLabels[key]}</dt><dd className="whitespace-pre-wrap break-words">{lead.fields[key]}</dd></div>)}
                <div><dt className={caption}>Stage and priority</dt><dd>{display(lead.stage)} · {display(lead.priority)}</dd></div>
                <div><dt className={caption}>Assigned agent</dt><dd>{agentName(config.agents, lead.assigned_to)}</dd></div>
                <div><dt className={caption}>Follow-up</dt><dd>{dateTime(lead.follow_up_at)}</dd></div>
                <div><dt className={caption}>Tags</dt><dd>{lead.tags.join(', ') || '—'}</dd></div>
            </dl>
            {lead.consent_at && <details className="text-sm"><summary>Contact-sharing consent</summary><p>{dateTime(lead.consent_at)} · {lead.consent_disclosure}</p></details>}
            {canEdit && <fieldset disabled={busy} className="grid grid-cols-2 gap-3">
                <Select label="Stage" value={lead.stage} options={leadStages} change={value => void act({ action: 'stage', stage: value as Stage })}/>
                <Select label="Assign agent" value={lead.assigned_to ?? ''} options={agentOptions(config)} placeholder="Unassigned" change={agent => void act({ action: 'assign', agent: agent || null })}/>
                <details className="col-span-full rounded-xl border border-border p-3">
                    <summary className="cursor-pointer font-semibold">Edit lead</summary>
                    <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={event => {
                        event.preventDefault();
                        const values = new FormData(event.currentTarget);
                        const fields = Object.fromEntries(leadFieldNames.map(key => [key, String(values.get(key) ?? '').trim()]).filter(([, value]) => value)) as LeadFields;
                        const followUp = String(values.get('followUp') ?? '');
                        void act({ action: 'edit', fields, priority: String(values.get('priority')) as Detail['priority'],
                            tags: tagsFrom(String(values.get('tags') ?? '')), followUp: followUp ? new Date(followUp).toISOString() : null });
                    }}>
                        {leadFieldNames.map(key => <label className={'space-y-1 ' + (key === 'description' ? 'sm:col-span-2' : '')} key={key}>
                            <span className={caption}>{leadFieldLabels[key]}</span>
                            {key === 'description' ? <textarea rows={3} maxLength={1800} className={inputStyle} name={key} defaultValue={lead.fields[key]}/>
                                : key === 'contactMethod' ? <select name={key} className={inputStyle} defaultValue={lead.fields[key] ?? ''}><option value="">Any</option>
                                    <option value="email">Email</option><option value="phone">Phone</option><option value="whatsapp">WhatsApp</option></select>
                                : <input name={key} type={key === 'email' ? 'email' : key === 'website' ? 'url' : 'text'} className={inputStyle}
                                    defaultValue={key === 'fullName' ? lead.name ?? '' : key === 'email' ? lead.email ?? '' : lead.fields[key]}/>}
                        </label>)}
                        <label className="space-y-1"><span className={caption}>Priority</span><select name="priority" className={inputStyle} defaultValue={lead.priority}>{leadPriorities.map(value => <option key={value} value={value}>{display(value)}</option>)}</select></label>
                        <label className="space-y-1"><span className={caption}>Tags (comma separated)</span><input name="tags" className={inputStyle} defaultValue={lead.tags.join(', ')}/></label>
                        <label className="space-y-1"><span className={caption}>Follow-up (local time)</span><input name="followUp" type="datetime-local" className={inputStyle}
                            defaultValue={lead.follow_up_at ? localInput(lead.follow_up_at) : ''}/></label>
                        <div className="sm:col-span-2"><Button type="submit" size="sm">Save lead</Button></div>
                    </form>
                </details>
            </fieldset>}
            <form className="space-y-2" onSubmit={async event => {
                event.preventDefault(); const form = event.currentTarget;
                const note = String(new FormData(form).get('note') ?? '').trim();
                if (note && await act({ action: 'note', note })) form.reset();
            }}><label className="block space-y-1"><span className={caption}>Internal note</span><textarea name="note" className={inputStyle} rows={3} maxLength={2000} required/></label>
                <Button type="submit" size="sm" variant="outline" disabled={busy}>Add note</Button></form>
            <section className="space-y-3"><h3 className="font-semibold">Activity</h3><ActivityList items={lead.activity} agents={config.agents}/></section>
            {config.canManage && <Button type="button" size="sm" variant="destructive" disabled={busy}
                onClick={() => { if (window.confirm('Permanently delete this lead and its contact information?')) void act({ action: 'delete' }); }}>Delete lead</Button>}
        </div> : !result.error && <p role="status" className={quiet}>Loading lead…</p>}
    </dialog>;
}

function localInput(value: string) {
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
const defaultForm: LeadForm = { enabled: false, gradual: false, disclosure: 'Share these details so our team can follow up about your request.',
    fields: [{ key: 'fullName', label: leadFieldLabels.fullName, required: false }, { key: 'email', label: leadFieldLabels.email, required: true }] };

function CaptureSettings({ base, website, config }: SocketScope) {
    const [bot, setBot] = useState('');
    const path = bot ? base + '/chatbots/' + bot + '/lead-form' : '';
    const stored = useStaffData<LeadForm | null>(path);
    return <section className={panel + ' space-y-3 p-4'}>
        <h2 className="font-semibold">Lead capture settings</h2>
        <Select label="Chatbot" value={bot} options={botOptions(config, website)} placeholder="Choose a chatbot" change={setBot}/>
        {stored.error && <LoadError message={stored.error} retry={stored.refresh}/>}
        {stored.data !== undefined && <CaptureEditor key={path} path={path} initial={stored.data ?? defaultForm}/>}
        <Retention base={base}/>
    </section>;
}

function CaptureEditor({ path, initial }: { path: string; initial: LeadForm }) {
    const [form, setForm] = useState(initial);
    const [status, setStatus] = useState('');
    const [busy, setBusy] = useState(false);
    function alter(key: typeof leadFieldNames[number], next?: LeadForm['fields'][number]) {
        setForm(current => ({ ...current, fields: next
            ? current.fields.some(field => field.key === key) ? current.fields.map(field => field.key === key ? next : field) : [...current.fields, next]
            : current.fields.filter(field => field.key !== key) }));
    }
    return <form className="space-y-3" onSubmit={async event => {
        event.preventDefault(); setBusy(true); setStatus('');
        try { await patch(path, leadForm.parse(form)); setStatus('Saved.'); }
        catch (cause) { setStatus(cause instanceof Error && cause.name === 'ZodError' ? 'Add a disclosure and select fields before enabling the form.' : (cause as Error).message); }
        finally { setBusy(false); }
    }}>
        <div className="flex flex-wrap gap-4 text-sm">
            <label><input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })}/> Enable contact form</label>
            <label><input type="checkbox" checked={form.gradual} onChange={e => setForm({ ...form, gradual: e.target.checked })}/> Ask one question at a time</label>
        </div>
        <label className="block space-y-1"><span className={caption}>Disclosure shown before consent</span><textarea className={inputStyle} rows={2} required
            maxLength={500} value={form.disclosure} onChange={e => setForm({ ...form, disclosure: e.target.value })}/></label>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{leadFieldNames.map(key => {
            const field = form.fields.find(value => value.key === key);
            return <fieldset key={key} className="space-y-2 rounded-lg border border-border p-2 text-sm">
                <label><input type="checkbox" checked={Boolean(field)} onChange={e => alter(key, e.target.checked ? { key, label: leadFieldLabels[key], required: false } : undefined)}/> {leadFieldLabels[key]}</label>
                {field && <div className="space-y-2"><label className="block"><span className={caption}>Field label</span><input className={inputStyle} required maxLength={80}
                    value={field.label} onChange={e => alter(key, { ...field, label: e.target.value })}/></label>
                    <label><input type="checkbox" checked={field.required} onChange={e => alter(key, { ...field, required: e.target.checked })}/> Required</label></div>}
            </fieldset>;
        })}</div>
        <Button type="submit" disabled={busy}>Save capture settings</Button><p role="status" className={quiet}>{status}</p>
    </form>;
}

function Retention({ base }: { base: string }) {
    const [status, setStatus] = useState('');
    const [busy, setBusy] = useState(false);
    return <details className="border-t border-border pt-3">
        <summary className="cursor-pointer text-sm font-semibold">Organization retention</summary>
        <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={async event => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            if (!window.confirm('Permanently delete up to 100 eligible records across this organization?')) return;
            setBusy(true);
            try {
                const count = await api<number>(base + '/retention', { method: 'POST',
                    body: JSON.stringify({ resource: values.get('resource'), before: values.get('before') }) });
                setStatus(count + ' deleted. The limit is 100 per run.');
            } catch (cause) { setStatus((cause as Error).message); }
            finally { setBusy(false); }
        }}>
            <label className="space-y-1"><span className={caption}>Record type</span><select name="resource" className={inputStyle}>
                <option value="conversations">Resolved and closed conversations</option><option value="leads">Leads</option></select></label>
            <label className="space-y-1"><span className={caption}>Older than (UTC)</span><input className={inputStyle} name="before" type="date" required/></label>
            <Button type="submit" variant="destructive" disabled={busy}>Purge records</Button>
        </form><p className={quiet + ' mt-2'} role="status">{status}</p>
    </details>;
}
