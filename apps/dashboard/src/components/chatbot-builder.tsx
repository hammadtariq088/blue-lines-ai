'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ZodError } from 'zod';
import { Bot, FlaskConical, Plus, Save } from 'lucide-react';
import { builderDraft, builderPublish, widgetSnippet, BUILDER_ASSET_BYTES, chatbotTemplates, starterDraft, type BuilderDraft, type WidgetSettings } from '@blue-lines/shared';
import { publicEnv } from '@/lib/env';
import { api } from '@/lib/api';
import { useWorkspace } from './workspace-context';
import { ChatbotPreview } from './chatbot-preview';
import { SessionList } from './chat-testing';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Empty, LoadError, PageHeading, Skeleton, panel } from './dashboard-ui';

const tabs = ['General', 'Appearance', 'AI Behavior', 'Knowledge', 'Leads', 'Deployment'] as const;
type Tab = typeof tabs[number];
type Summary = { id: string; name: string; status: string; publicId?: string; revision: number; publishedAt: string | null; hasUnpublishedChanges: boolean };
type Source = { id: string; title: string; status: string };
type Detail = Summary & {
    draft: BuilderDraft | null; sources: Source[];
    legacy: { instructions?: string; contact?: string; dailyTokens?: number; requestsPerMinute?: number } | null;
};
type Listing = { bots: Summary[]; liveTesting: boolean };
const errorMessage = (error: unknown) => {
    if (error instanceof ZodError) return error.issues.map(item => `${String(item.path.at(-1) ?? 'Configuration')}: ${item.message}`).join(' ');
    return error instanceof Error ? error.message : 'Chatbot configuration could not be updated.';
};
const displayStatus = (bot: Summary) => bot.status === 'paused' ? 'Disabled' : bot.publishedAt ? 'Published' : 'Draft';
const field = 'mt-2 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm';

function Text({ label, value, onChange, max, multiline = false, type = 'text' }: {
    label: string; value: string; onChange: (value: string) => void; max: number; multiline?: boolean; type?: string;
}) {
    return <label className="block text-sm font-medium">{label}{multiline
        ? <textarea rows={4} maxLength={max} value={value} onChange={e => onChange(e.target.value)} className={field}/>
        : <Input type={type} value={value} maxLength={max} onChange={e => onChange(e.target.value)} className="mt-2"/>}</label>;
}
function Select<T extends string>({ label, value, items, onChange }: { label: string; value: T; items: [T, string][]; onChange: (v: T) => void }) {
    return <label className="block text-sm font-medium">{label}<select className={field} value={value} onChange={e => onChange(e.target.value as T)}>
        {items.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label>;
}
function Flag({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
    return <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)} className="mt-1"/>{label}</label>;
}
function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
    return <label className="block text-sm font-medium">{label}<Input type="number" min={min} max={max} step={1} value={value}
        onChange={e => onChange(Number(e.target.value))} className="mt-2"/></label>;
}

async function assetFromFile(file: File) {
    if (!file.size || file.size > BUILDER_ASSET_BYTES) throw new Error('Use a PNG up to 24 KB and 512 × 512 pixels.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (bytes.length < 45 || signature.some((value, index) => bytes[index] !== value) ||
        view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
        view.getUint32(16) < 1 || view.getUint32(16) > 512 || view.getUint32(20) < 1 || view.getUint32(20) > 512 ||
        view.getUint32(bytes.length - 8) !== 0x49454e44 || view.getUint32(bytes.length - 4) !== 0xae426082) {
        throw new Error('Use a PNG up to 24 KB and 512 × 512 pixels.');
    }
    return 'data:image/png;base64,' + btoa(Array.from(bytes, value => String.fromCharCode(value)).join(''));
}

function initialDraft(detail: Detail | undefined, host: string) {
    if (detail?.draft) return builderDraft.parse(detail.draft);
    const draft = starterDraft(detail?.name, host);
    if (detail?.legacy) {
        draft.ai.instructions = detail.legacy.instructions ?? '';
        draft.ai.dailyTokens = detail.legacy.dailyTokens ?? draft.ai.dailyTokens;
        draft.ai.requestsPerMinute = detail.legacy.requestsPerMinute ?? draft.ai.requestsPerMinute;
        if (detail.legacy.contact) draft.widget.supportMessage = detail.legacy.contact;
    }
    return draft;
}
function normalizedDraft(draft: BuilderDraft) {
    return builderDraft.parse({
        ...draft,
        widget: { ...draft.widget, domains: [...new Set(draft.widget.domains.map(v => v.trim().toLowerCase()).filter(Boolean))],
            suggestions: draft.widget.suggestions.map(v => v.trim()).filter(Boolean) },
    });
}

function BuilderEditor({ detail, host, organization, website, base, liveBase, liveTesting, onSummary, onDelete }: {
    detail?: Detail; host: string; organization: string; website: string; base: string; liveBase: string;
    liveTesting: boolean; onSummary: (summary: Summary, select?: boolean) => void; onDelete: (id: string) => void;
}) {
    const [summary, setSummary] = useState<Summary | undefined>(detail);
    const [draft, setDraft] = useState(() => initialDraft(detail, host));
    const [saved, setSaved] = useState(() => detail?.draft ? JSON.stringify(initialDraft(detail, host)) : '');
    const [tab, setTab] = useState<Tab>('General');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [testOpen, setTestOpen] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [template, setTemplate] = useState('');
    const { widget, ai } = draft;
    const dirty = JSON.stringify(draft) !== saved;
    const sources = detail?.sources ?? [];
    const unavailable = ai.knowledgeSourceIds.filter(id => !sources.some(source => source.id === id));

    function updateWidget<K extends keyof WidgetSettings>(key: K, value: WidgetSettings[K]) {
        setDraft(current => ({ ...current, widget: { ...current.widget, [key]: value } }));
    }
    function updateAI<K extends keyof BuilderDraft['ai']>(key: K, value: BuilderDraft['ai'][K]) {
        setDraft(current => ({ ...current, ai: { ...current.ai, [key]: value } }));
    }
    async function action(work: () => Promise<void>) {
        if (busy) return;
        setBusy(true); setError(''); setNotice('');
        try { await work(); }
        catch (e) { setError(errorMessage(e)); }
        finally { setBusy(false); }
    }

    function save() {
        return action(async () => {
            const canonical = normalizedDraft(draft);
            const data = await api<Summary>(summary ? `${base}/${summary.id}` : base, {
                method: summary ? 'PATCH' : 'POST', body: JSON.stringify({ draft: canonical, revision: summary?.revision ?? 0 }),
            });
            setSummary(data); setDraft(canonical); setSaved(JSON.stringify(canonical));
            onSummary(data, !summary);
            setNotice('Draft saved.');
        });
    }

    function change(operation: 'publish' | 'disable' | 'duplicate' | 'delete') {
        if (!summary) return;
        void action(async () => {
            if (operation === 'publish') builderPublish.parse(draft);
            const payload = { body: JSON.stringify({ revision: summary.revision }) };
            if (operation === 'delete') {
                await api(`${base}/${summary.id}`, { method: 'DELETE', ...payload });
                onDelete(summary.id);
                return;
            }
            const data = await api<Summary>(`${base}/${summary.id}/${operation}`, { method: 'POST', ...payload });
            if (operation !== 'duplicate') setSummary(data);
            onSummary(data, operation === 'duplicate');
            if (operation === 'disable') setTestOpen(false);
            setNotice(operation === 'publish' ? 'Configuration published. Installation has not been verified.'
                : operation === 'disable' ? 'Chatbot disabled.' : 'Configuration duplicated as a draft.');
        });
    }

    function applyTemplate() {
        const chosen = chatbotTemplates.find(item => item.name === template);
        if (!chosen) return;
        setDraft(current => ({
            widget: { ...current.widget, name: chosen.name + ' assistant', description: chosen.description,
                suggestions: [...chosen.suggestions] },
            ai: { ...current.ai, instructions: chosen.instructions },
        }));
    }

    const form = {
        General: <>
            <div className="grid gap-2 rounded-xl bg-muted p-3 text-sm sm:grid-cols-2">
                <div><p className="text-xs text-muted-foreground">Organization</p><p className="break-words font-medium">{organization}</p></div>
                <div><p className="text-xs text-muted-foreground">Website</p><p className="break-words font-medium">{website}</p></div>
            </div>
            <Text label="Chatbot name" value={widget.name} max={120} onChange={v => updateWidget('name', v)}/>
            <Text label="Description" value={widget.description} max={500} multiline onChange={v => updateWidget('description', v)}/>
            <label className="block text-sm font-medium">Editable template<select className={field} value={template} onChange={e => setTemplate(e.target.value)}>
                <option value="">Choose a template</option>{chatbotTemplates.map(item => <option key={item.name}>{item.name}</option>)}
            </select></label>
            <Button variant="outline" disabled={!template} onClick={applyTemplate}>Apply template to this draft</Button>
        </>,
        Appearance: <>
            <div className="grid gap-4 sm:grid-cols-2">{([['avatar', 'Chatbot avatar'], ['logo', 'Business logo']] as const).map(([key, label]) => <div key={key}>
                <label className="block text-sm font-medium">{label}<Input type="file" accept=".png,image/png" className="mt-2 py-2" onChange={e => {
                    setError(''); const file = e.target.files?.[0]; e.target.value = '';
                    if (file) void assetFromFile(file).then(value => updateWidget(key, value), error => setError(errorMessage(error)));
                }}/></label>{widget[key] && <Button variant="ghost" className="mt-1" onClick={() => updateWidget(key, null)}>Remove {label.toLowerCase()}</Button>}
            </div>)}</div>
            <p className="text-xs text-muted-foreground">PNG only. Maximum 24 KB and 512 × 512 pixels per image.</p>
            <div className="grid gap-3 sm:grid-cols-2">{([['primary','Primary'],['header','Header'],['background','Background'],['assistantBubble','Assistant bubble'],['visitorBubble','Visitor bubble']] as const).map(([key,label]) =>
                <label key={key} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2 text-sm font-medium">{label}
                    <input type="color" value={widget[key]} onChange={e => updateWidget(key, e.target.value)} className="h-8 w-12 cursor-pointer"/></label>)}</div>
            <div className="grid gap-3 sm:grid-cols-2">
                <Select label="Button icon" value={widget.icon} items={[[ 'message', 'Message' ], [ 'sparkles', 'Sparkles' ], [ 'help', 'Help' ]]} onChange={v => updateWidget('icon', v)}/>
                <Select label="Widget position" value={widget.position} items={[[ 'left', 'Left' ], [ 'right', 'Right' ]]} onChange={v => updateWidget('position', v)}/>
                <NumberField label="Width (px)" value={widget.width} min={280} max={480} onChange={v => updateWidget('width', v)}/>
                <NumberField label="Height (px)" value={widget.height} min={360} max={720} onChange={v => updateWidget('height', v)}/>
                <NumberField label="Border radius (px)" value={widget.radius} min={0} max={32} onChange={v => updateWidget('radius', v)}/>
                <Select label="Theme" value={widget.theme} items={[[ 'light', 'Light' ], [ 'dark', 'Dark' ], [ 'system', 'System' ]]} onChange={v => updateWidget('theme', v)}/>
            </div>
            <Flag label="Show Blue Lines AI branding" value={widget.showBranding} onChange={v => updateWidget('showBranding', v)}/>
        </>,
        'AI Behavior': <>
            <Select label="Default language" value={widget.language} items={[[ 'en', 'English' ], [ 'ur', 'Urdu' ], [ 'ur-Latn', 'Roman Urdu' ]]} onChange={v => updateWidget('language', v)}/>
            <Text label="Welcome message" max={500} value={widget.welcome} onChange={v => updateWidget('welcome', v)} multiline/>
            <Text label="Suggested questions (one per line)" max={605} value={widget.suggestions.join('\n')} onChange={v => updateWidget('suggestions', v.split('\n'))} multiline/>
            <Text label="Input placeholder" max={100} value={widget.placeholder} onChange={v => updateWidget('placeholder', v)}/>
            <Select label="AI personality" value={ai.personality} items={[[ 'professional', 'Professional' ], [ 'friendly', 'Friendly' ], [ 'concise', 'Concise' ], [ 'warm', 'Warm' ]]} onChange={v => updateAI('personality', v)}/>
            <Text label="Private system instructions" max={3000} value={ai.instructions} onChange={v => updateAI('instructions', v)} multiline/>
            <Text label="Human support message" max={320} value={widget.supportMessage} onChange={v => updateWidget('supportMessage', v)} multiline/>
            <Text label="WhatsApp number (international format)" max={16} value={widget.whatsapp} onChange={v => updateWidget('whatsapp', v)}/>
            <Text label="Contact email" type="email" max={160} value={widget.email} onChange={v => updateWidget('email', v)}/>
        </>,
        Knowledge: <>
            <p className="text-sm text-muted-foreground">Select the Ready sources this chatbot should use and save the draft before opening a private test.</p>
            {sources.map(source => <Flag key={source.id} label={`${source.title} · ${source.status}`}
                value={ai.knowledgeSourceIds.includes(source.id)} onChange={checked => updateAI('knowledgeSourceIds',
                    checked ? [...ai.knowledgeSourceIds, source.id] : ai.knowledgeSourceIds.filter(id => id !== source.id))}/>)}
            {!sources.length && <p className="text-sm">No sources are assigned to this chatbot.</p>}
            {!!unavailable.length && <Button variant="outline" onClick={() => updateAI('knowledgeSourceIds', ai.knowledgeSourceIds.filter(id => !unavailable.includes(id)))}>Remove unavailable selections</Button>}
            <Button asChild variant="outline"><Link href="/knowledge-base">Manage knowledge sources</Link></Button>
        </>,
        Leads: <>
            <Flag label="Enable lead capture preferences" value={widget.leads.enabled} onChange={v => updateWidget('leads', { ...widget.leads, enabled: v })}/>
            <Flag label="Ask for a name" value={widget.leads.name} onChange={v => updateWidget('leads', { ...widget.leads, name: v })}/>
            <Flag label="Ask for an email address" value={widget.leads.email} onChange={v => updateWidget('leads', { ...widget.leads, email: v })}/>
            <Text label="Consent message" max={320} value={widget.leads.consent} onChange={v => updateWidget('leads', { ...widget.leads, consent: v })} multiline/>
            <Text label="Privacy policy URL" type="url" max={600} value={widget.privacyUrl} onChange={v => updateWidget('privacyUrl', v)}/>
            <p className="text-sm text-muted-foreground">These preferences are saved for a future widget. The preview collects no personal data.</p>
        </>,
        Deployment: <>
            <div className="rounded-xl bg-muted p-4 text-sm"><p className="font-semibold">{summary ? displayStatus(summary) : 'New draft'}</p>
                <p className="mt-1 text-muted-foreground">Widget installation has not been verified. Publishing saves a configuration snapshot.</p></div>
            <Text label="Allowed website domains (one per line)" max={3050} value={widget.domains.join('\n')} onChange={v => updateWidget('domains', v.split('\n'))} multiline/>
            <div className="grid gap-3 sm:grid-cols-2">
                <NumberField label="Daily chat and retrieval tokens" value={ai.dailyTokens} min={1000} max={1000000} onChange={v => updateAI('dailyTokens', v)}/>
                <NumberField label="Requests per minute" value={ai.requestsPerMinute} min={1} max={10} onChange={v => updateAI('requestsPerMinute', v)}/>
                {([
                    ['knowledgeDailyTokens', 'Daily knowledge indexing tokens'],
                    ['catalogDailyTokens', 'Daily catalog embedding tokens'],
                    ['monthlyUsd', 'Monthly AI spending limit (USD)'],
                ] as const).map(([key, label]) => <label key={key} className="block text-sm font-medium">{label}
                    <Input className="mt-2" type="number" min={key === 'monthlyUsd' ? 0.01 : 1000}
                        max={key === 'monthlyUsd' ? 1000000 : 10000000} step={key === 'monthlyUsd' ? 0.01 : 1}
                        placeholder="Use operator default" value={ai[key] ?? ''}
                        onChange={e => updateAI(key, e.target.value === '' ? undefined : Number(e.target.value))}/>
                </label>)}
            </div>
            <div className="flex flex-wrap gap-2">
                <Button disabled={busy || dirty} onClick={() => change('publish')}>{summary?.status === 'paused' ? 'Publish and enable' : 'Publish saved draft'}</Button>
                <Button variant="outline" disabled={busy || !summary || summary.status === 'paused'} onClick={() => change('disable')}>Disable</Button>
                <Button variant="outline" disabled={busy || dirty} onClick={() => change('duplicate')}>Duplicate saved draft</Button>
                <Button variant="ghost" disabled={busy || !summary} onClick={() => setConfirmDelete(true)}>Delete chatbot</Button>
            </div>
            {summary?.publishedAt && summary.publicId && <label className="block text-sm font-medium">Installation snippet
                <textarea readOnly rows={3} spellCheck={false} className={field + ' font-mono'} value={widgetSnippet(publicEnv().api, summary.publicId)}/>
                <span className="mt-1 block text-xs text-muted-foreground">Requires a published chatbot and an approved website origin on the API.</span>
            </label>}
            {confirmDelete && <section aria-label="Confirm chatbot deletion" className="space-y-3 rounded-lg border border-red-400 p-3 text-sm">
                <p>Delete this chatbot, its test conversations, and its assigned knowledge sources?</p>
                <div className="flex flex-wrap gap-2"><Button variant="destructive" disabled={busy} onClick={() => change('delete')}>Confirm delete</Button>
                    <Button variant="outline" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel</Button></div>
            </section>}
        </>,
    };

    return <>
        {error && <div className="mb-4"><LoadError message={error}/></div>}
        {notice && <p role="status" className="mb-4 text-sm font-medium">{notice}</p>}
        <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <section className={`${panel} min-w-0`} aria-label="Chatbot configuration">
                <div role="tablist" aria-label="Configuration tabs" className="flex flex-wrap gap-1 border-b border-border p-2">
                    {tabs.map((name, i) => <button type="button" key={name} id={`bot-tab-${i}`} role="tab" aria-selected={tab === name}
                        aria-controls={`bot-panel-${i}`} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)}
                        onKeyDown={e => {
                            const next = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length
                                : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
                            if (next >= 0) { e.preventDefault(); setTab(tabs[next]); document.getElementById(`bot-tab-${next}`)?.focus(); }
                        }}
                        className={`rounded-lg px-3 py-2 text-sm ${tab === name ? 'bg-primary/10 font-semibold text-primary' : 'hover:bg-muted'}`}>{name}</button>)}
                </div>
                {tabs.map((name, i) => <div key={name} id={`bot-panel-${i}`} role="tabpanel" aria-labelledby={`bot-tab-${i}`} hidden={tab !== name} className="p-5">
                    <fieldset disabled={busy} className="min-w-0 space-y-4">{form[name]}</fieldset></div>)}
                <div className="flex flex-wrap items-center gap-2 border-t border-border p-4">
                    <Button disabled={busy || !dirty} onClick={() => void save()}><Save size={16}/>Save draft</Button>
                    <Button variant="outline" disabled={busy || !liveTesting || dirty || summary?.status === 'paused'} aria-expanded={testOpen && !dirty}
                        onClick={() => setTestOpen(v => !v)}><FlaskConical size={16}/>{testOpen ? 'Close AI test' : 'Open AI test'}</Button>
                    <p className="w-full text-xs text-muted-foreground">{liveTesting ? 'The separate live test uses the saved draft and your approved budget.' : 'Live AI testing is disabled in this environment.'}</p>
                </div>
            </section>
            <ChatbotPreview widget={widget}/>
        </div>
        {testOpen && !dirty && liveTesting && summary?.status !== 'paused' && summary && <section className="mt-6 space-y-4" aria-label="Live AI test">
            <h2 className="text-lg font-semibold">Live AI test</h2>
            <SessionList key={summary.id} bot={summary} base={liveBase}/>
        </section>}
    </>;
}

function SelectedBuilder({ selected, ...props }: Omit<React.ComponentProps<typeof BuilderEditor>, 'detail'> & { selected: string }) {
    const { base } = props;
    const [detail, setDetail] = useState<Detail>();
    const [error, setError] = useState('');
    const [tryAgain, setTryAgain] = useState(0);
    useEffect(() => {
        if (!selected) return;
        const controller = new AbortController();
        void api<Detail>(`${base}/${selected}`, { signal: controller.signal }).then(value => {
            if (!controller.signal.aborted) {
                if (value.draft) builderDraft.parse(value.draft);
                setDetail(value);
            }
        }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
        return () => controller.abort();
    }, [base, selected, tryAgain]);
    if (error) return <LoadError message={error} retry={() => { setError(''); setTryAgain(value => value + 1); }}/>;
    return selected && !detail ? <Skeleton label="Loading chatbot configuration"/> : <BuilderEditor detail={detail} {...props}/>;
}

function WebsiteBuilder({ base, liveBase, host, organization, website }: { base: string; liveBase: string; host: string; organization: string; website: string }) {
    const [directory, setDirectory] = useState<Listing>();
    const [selected, setSelected] = useState('');
    const [error, setError] = useState('');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        void api<Listing>(base, { signal: controller.signal }).then(value => {
            if (!controller.signal.aborted) { setDirectory(value); setSelected(value.bots[0]?.id ?? ''); }
        }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
        return () => controller.abort();
    }, [base, attempt]);
    if (!directory) return error ? <LoadError message={error} retry={() => { setError(''); setAttempt(v => v + 1); }}/> : <Skeleton/>;
    return <>
        <div className={`${panel} mb-5 flex flex-wrap items-end gap-3 p-4`}>
            <label className="min-w-0 flex-1 text-sm font-medium">Chatbot<select className={field} value={selected} onChange={e => setSelected(e.target.value)}>
                <option value="">New chatbot draft</option>
                {directory.bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name} · {displayStatus(bot)}{bot.publishedAt && bot.hasUnpublishedChanges ? ' · Unpublished edits' : ''}</option>)}
            </select></label>
            <Button variant="outline" onClick={() => setSelected('')}><Plus size={16}/>New chatbot</Button>
        </div>
        <SelectedBuilder key={selected} selected={selected} host={host} website={website} organization={organization} base={base} liveBase={liveBase}
            liveTesting={directory.liveTesting} onSummary={(summary, select) => {
                setDirectory(value => value && ({ ...value, bots: [summary, ...value.bots.filter(row => row.id !== summary.id)] }));
                if (select) setSelected(summary.id);
            }} onDelete={id => {
                setDirectory(value => value && ({ ...value, bots: value.bots.filter(row => row.id !== id) }));
                setSelected('');
            }}/>
    </>;
}

export function ChatbotBuilder() {
    const w = useWorkspace();
    const path = w.website ? `/organizations/${w.organizationId}/websites/${w.website.id}` : '';
    return <>
        <PageHeading title="Chatbot builder" description="Design, configure, and preview a white-label assistant for your website."/>
        {w.organizationError || w.websiteError ? <LoadError message={w.organizationError || w.websiteError} retry={w.organizationError ? w.reloadOrganizations : w.reloadWebsites}/>
            : w.websiteLoading || w.organizationLoading ? <Skeleton/> : w.website ?
                <WebsiteBuilder key={path} base={path + '/builder'} liveBase={path + '/internal-chat/chatbots'} host={new URL(w.website.url).hostname}
                    organization={w.organization?.name ?? 'Organization'} website={w.website.name}/>
                : <div className={panel}><Empty icon={Bot} title="Choose a website" description="Select a registered website in the workspace switcher to create or edit a chatbot."/></div>}
    </>;
}
