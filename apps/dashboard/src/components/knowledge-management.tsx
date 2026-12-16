'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { BookOpen, FileText, Plus, RefreshCw } from 'lucide-react';
import type { KnowledgeJobStatus } from '@blue-lines/shared';
import { api } from '@/lib/api';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Empty, LoadError, PageHeading, Skeleton, panel } from './dashboard-ui';
import { useWorkspace } from './workspace-context';

const types = { manual: 'Manual information', faq: 'FAQ', url: 'Website URL', sitemap: 'Sitemap', pdf: 'PDF file', txt: 'TXT file' };
type SourceType = keyof typeof types;
type Source = {
    id: string; title: string; source_type: SourceType; status: string; chatbot_id: string;
    job_id: string | null; file_ready: boolean; failure: string | null; location: string | null;
    job: KnowledgeJobStatus | null; indexed_pages: number; indexed_chunks: number;
};
type Editor = { id?: string; title: string; bot: string; type: SourceType; text?: string; location?: string };
type Directory = { sources: Source[]; capabilities: { ingestion: boolean; crawl: boolean; automatic: boolean } };
type Bot = { id: string; name: string };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Knowledge sources could not be updated.';

function isFile(type: SourceType) { return type === 'pdf' || type === 'txt'; }
function isWebsite(type: SourceType) { return type === 'url' || type === 'sitemap'; }

const stageLabels = {
    crawling: 'Crawling', extracting: 'Extracting', chunking: 'Chunking',
    embedding: 'Generating embeddings', indexing: 'Indexing',
};
function activeJob(source: Source) {
    return source.job?.state === 'pending' || source.job?.state === 'processing';
}
function statusLabel(source: Source) {
    const state = source.job?.state ?? source.status;
    if (source.job_id && !source.job && (state === 'pending' || state === 'processing')) return 'Failed';
    if (state === 'pending') return source.job_id ? 'Queued' : 'Not indexed';
    if (state === 'processing') return source.job?.stage ? stageLabels[source.job.stage] : 'Indexing';
    if (state === 'cancelled' || source.failure === 'Cancelled') return 'Cancelled';
    return state === 'ready' ? 'Ready' : 'Failed';
}

function SourceProgress({ source }: { source: Source }) {
    const { job } = source;
    const timestamps = job ? [
        ['Queued', job.queued_at], ['Started', job.started_at], ['Last heartbeat', activeJob(source) ? job.heartbeat_at : null],
        ['Next attempt', job.next_attempt_at], ['Finished', job.finished_at],
    ] : [];
    return <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {isWebsite(source.source_type) && <><dt>Indexed pages</dt><dd>{source.indexed_pages}</dd></>}
        <dt>Indexed chunks</dt><dd>{source.indexed_chunks}</dd>
        {job && job.attempts > 0 && <>
            <dt>Attempts started</dt><dd>{job.attempts}</dd>
            {isWebsite(source.source_type) && <><dt>Pages extracted</dt><dd>{job.pages_extracted}</dd></>}
            {job.chunks_planned > 0 && <><dt>Chunks embedded this attempt</dt><dd>{job.chunks_embedded} of {job.chunks_planned}</dd></>}
        </>}
        {timestamps.map(([label, value]) => value && <div key={label} className="contents">
            <dt>{label}</dt><dd><time dateTime={value}>{new Date(value).toLocaleString()}</time></dd>
        </div>)}
    </dl>;
}

function SourceEditor({ editor, bots, busy, save, cancel }: {
    editor: Editor; bots: Bot[]; busy: boolean;
    save: (editor: Editor, permission: boolean, file: File | null) => Promise<void>; cancel: () => void;
}) {
    const [type, setType] = useState(editor.type);
    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const uploaded = form.get('file');
        await save({
            ...editor, type, title: String(form.get('title')), bot: String(form.get('bot')),
            text: String(form.get('text') ?? ''), location: String(form.get('location') ?? ''),
        }, form.get('permission') === 'on', uploaded instanceof File ? uploaded : null);
    }
    return <form className={`${panel} mb-5 space-y-4 p-5`} onSubmit={submit}>
        <h2 className="font-semibold">{editor.id ? 'Edit source' : 'Add knowledge source'}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium">Title<Input name="title" defaultValue={editor.title} minLength={2} maxLength={180} required className="mt-2"/></label>
            <label className="block text-sm font-medium">Chatbot<select name="bot" defaultValue={editor.bot} className="mt-2 block h-11 w-full rounded-lg border border-border bg-background px-3">
                {bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
            </select></label>
        </div>
        <label className="block text-sm font-medium">Source type<select value={type} disabled={Boolean(editor.id)} onChange={e => setType(e.target.value as SourceType)} className="mt-2 block h-11 w-full rounded-lg border border-border bg-background px-3">
            {Object.entries(types).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>
        {isWebsite(type) ? <>
            <label className="block text-sm font-medium">HTTPS URL<Input name="location" defaultValue={editor.location ?? ''} type="url" maxLength={1800} required className="mt-2"/></label>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="permission" required className="mt-0.5"/>I have permission to crawl and use this website’s public content.</label>
        </> : isFile(type) ? editor.id
            ? <p className="text-sm text-muted-foreground">To replace the attachment, create a new source and delete the old one.</p>
            : <label className="block text-sm font-medium">Private attachment, up to 2 MB<Input type="file" name="file" accept={type === 'pdf' ? '.pdf,application/pdf' : '.txt,text/plain'} required className="mt-2 py-2"/></label>
            : <label className="block text-sm font-medium">{type === 'faq' ? 'Questions and answers' : 'Approved business information'}
                <textarea name="text" defaultValue={editor.text ?? ''} dir="auto" required rows={5} maxLength={5000} className="mt-2 block w-full rounded-lg border border-border bg-background p-3"/>
            </label>}
        <div className="flex flex-wrap gap-2"><Button disabled={busy}>{busy ? 'Saving…' : 'Save source'}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={cancel}>Cancel</Button></div>
    </form>;
}

function Sources({ base }: { base: string }) {
    const [directory, setDirectory] = useState<Directory>();
    const [bots, setBots] = useState<Bot[]>([]);
    const [editor, setEditor] = useState<Editor>();
    const [deleting, setDeleting] = useState<Source>();
    const [error, setError] = useState('');
    const [refreshError, setRefreshError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const load = useCallback(async (signal?: AbortSignal) => {
        const [data, chatbots] = await Promise.all([api<Directory>(base, { signal }), api<Bot[]>(base + '/chatbots', { signal })]);
        if (!signal?.aborted) { setDirectory(data); setBots(chatbots); }
    }, [base]);
    useEffect(() => {
        const controller = new AbortController();
        void load(controller.signal).catch(e => { if (!controller.signal.aborted) setError(errorText(e)); });
        return () => controller.abort();
    }, [load]);

    const hasActiveJob = directory?.sources.some(activeJob) ?? false;
    useEffect(() => {
        if (!hasActiveJob || busy) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function refresh() {
            try {
                const data = await api<Directory>(base, { signal: controller.signal });
                if (!controller.signal.aborted) { setDirectory(data); setRefreshError(''); }
                if (!data.sources.some(activeJob)) return;
            } catch {
                if (!controller.signal.aborted) setRefreshError('Could not refresh job status. Retrying in a few seconds.');
            }
            if (!controller.signal.aborted) timer = setTimeout(refresh, 4000);
        }
        timer = setTimeout(refresh, 4000);
        return () => { controller.abort(); clearTimeout(timer); };
    }, [base, hasActiveJob, busy]);

    async function action(work: () => Promise<void>) {
        if (busy) return;
        setBusy(true); setError(''); setNotice('');
        try { await work(); await load(); setRefreshError(''); }
        catch (e) { setError(errorText(e)); }
        finally { setBusy(false); }
    }

    async function save(draft: Editor, permission: boolean, file: File | null) {
        await action(async () => {
            if (isFile(draft.type) && !draft.id) {
                if (!file?.size || file.size > 2 * 1024 * 1024) throw new Error('Choose a file up to 2 MB.');
                const params = new URLSearchParams({ title: draft.title, bot: draft.bot });
                await api(`${base}/files?${params}`, {
                    method: 'POST', body: file, headers: { 'Content-Type': draft.type === 'pdf' ? 'application/pdf' : 'text/plain' },
                });
            } else {
                const payload = {
                    title: draft.title, bot: draft.bot, type: draft.type,
                    ...(isWebsite(draft.type) ? { location: draft.location, permission } : isFile(draft.type) ? {} : { text: draft.text }),
                };
                await api(draft.id ? `${base}/${draft.id}` : base, { method: draft.id ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
            }
            setEditor(undefined);
            setNotice('Source saved.');
        });
    }

    useEffect(() => {
        if (directory && location.hash.startsWith('#source-')) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'nearest' });
    }, [directory]);

    if (!directory) return error ? <LoadError message={error} retry={() => void action(async () => {})}/> : <Skeleton/>;
    return <>
        <div className="mb-5 flex flex-wrap gap-2">
            <Button disabled={!bots.length || busy} onClick={() => setEditor({ type: 'manual', title: '', bot: bots[0].id })}><Plus size={16}/>Add source</Button>
            <Button variant="outline" disabled={busy} onClick={() => void action(async () => {})}><RefreshCw size={16}/>Refresh status</Button>
        </div>
        {!directory.capabilities.ingestion && <p className="mb-4 text-sm text-muted-foreground">Private indexing is disabled. You can save sources for later.</p>}
        {error && <div className="mb-4"><LoadError message={error}/></div>}
        {refreshError && <p role="status" className="mb-4 text-sm">{refreshError}</p>}
        {notice && <p role="status" className="mb-4 break-words text-sm">{notice}</p>}
        {editor && <SourceEditor key={editor.id ?? 'new'} editor={editor} save={save} busy={busy} bots={bots} cancel={() => setEditor(undefined)}/>}
        {deleting && <section className={`${panel} mb-5 space-y-3 p-5`} aria-labelledby="delete-knowledge-title">
            <h2 id="delete-knowledge-title" className="font-semibold">Delete {deleting.title}?</h2>
            <p className="text-sm text-muted-foreground">This removes the source and its indexed content.</p>
            <div className="flex gap-2"><Button variant="destructive" disabled={busy} onClick={() => void action(async () => {
                await api(`${base}/${deleting.id}`, { method: 'DELETE' }); setDeleting(undefined);
            })}>Delete source</Button><Button variant="outline" disabled={busy} onClick={() => setDeleting(undefined)}>Cancel</Button></div>
        </section>}
        {!directory.sources.length ? <div className={panel}><Empty icon={BookOpen} title={bots.length ? 'No knowledge sources' : 'Create a test chatbot first'}
            description={bots.length ? 'Add a document, approved website URL, or business information.' : 'Knowledge sources must be assigned to a chatbot on this website.'}
            action={!bots.length && <Button asChild variant="outline"><Link href="/chatbots">Go to Chatbots</Link></Button>}/></div> :
            <div className="grid gap-4 lg:grid-cols-2">
                {directory.sources.map(source => {
                    const inProgress = activeJob(source);
                    const label = statusLabel(source);
                    const missingJob = source.job_id && !source.job && ['pending', 'processing'].includes(source.status);
                    return <article key={source.id} id={'source-' + source.id} className={`${panel} min-w-0 p-5`}>
                        <div className="flex items-start justify-between gap-3"><h2 className="break-words font-semibold"><FileText size={16} className="mr-2 inline text-primary"/>{source.title}</h2>
                            <span className="rounded-full bg-muted px-2 py-1 text-xs font-semibold">{label}</span></div>
                        <p className="mt-2 text-sm text-muted-foreground">{types[source.source_type]} · {bots.find(bot => bot.id === source.chatbot_id)?.name ?? 'Chatbot unavailable'}</p>
                        {source.location && <p className="mt-1 break-all text-xs text-muted-foreground">{source.location}</p>}
                        <SourceProgress source={source}/>
                        {missingJob && <p className="mt-2 text-sm">The previous job is unavailable. Queue indexing again.</p>}
                        {source.failure && label !== 'Cancelled' && <p className="mt-2 text-sm">{source.failure}</p>}
                        {inProgress && source.job?.automatic === false && <p className="mt-2 text-sm">An operator must run this job manually.</p>}
                        {isFile(source.source_type) && !source.file_ready && <p className="mt-2 text-sm">Upload incomplete. Delete this entry and upload again.</p>}
                        {inProgress && <p className="mt-2 break-all text-xs text-muted-foreground">Job ID <code>{source.job_id}</code></p>}
                        <div className="mt-4 flex flex-wrap gap-2">
                            {inProgress ? <Button variant="outline" disabled={busy} onClick={() => void action(async () => {
                                await api(`${base}/${source.id}/cancel`, { method: 'POST', body: JSON.stringify({ jobId: source.job_id }) });
                            })}>Cancel job</Button> : <Button variant="outline"
                                disabled={busy || !directory.capabilities.ingestion || (isWebsite(source.source_type) && !directory.capabilities.crawl) || (isFile(source.source_type) && !source.file_ready)}
                                onClick={() => void action(async () => {
                                    const needsPermission = directory.capabilities.automatic && isWebsite(source.source_type);
                                    if (needsPermission && !window.confirm('Confirm that you have permission to crawl and use this website’s public content.')) return;
                                    const result = await api<{ jobId: string }>(`${base}/${source.id}/jobs`, {
                                        method: 'POST', body: JSON.stringify(needsPermission ? { permission: true } : {}),
                                    });
                                    setNotice(directory.capabilities.automatic ? `Queued job ${result.jobId}.`
                                        : `Queued job ${result.jobId}. Share this ID with the indexing operator.`);
                                })}>{label === 'Ready' ? 'Re-index' : label === 'Failed' ? 'Retry' : 'Queue indexing'}</Button>}
                            <Button variant="ghost" disabled={busy} onClick={() => void action(async () => {
                                setEditor(await api<Editor>(`${base}/${source.id}`));
                            })}>Edit</Button>
                            <Button variant="ghost" disabled={busy} onClick={() => setDeleting(source)}>Delete</Button>
                        </div>
                    </article>;
                })}
            </div>}
    </>;
}

export function KnowledgeManagement() {
    const w = useWorkspace();
    return <>
        <PageHeading title="Knowledge Base" description="Manage approved sources for the selected website and chatbot."/>
        {w.organizationError || w.websiteError ? <LoadError message={w.organizationError || w.websiteError} retry={w.organizationError ? w.reloadOrganizations : w.reloadWebsites}/>
            : w.websiteLoading || w.organizationLoading ? <Skeleton/>
                : w.website ? <Sources key={w.website.id} base={`/organizations/${w.organizationId}/websites/${w.website.id}/knowledge`}/>
                    : <div className={panel}><Empty icon={BookOpen} title="Select a website" description="Choose a registered website in the workspace switcher."/></div>}
    </>;
}
