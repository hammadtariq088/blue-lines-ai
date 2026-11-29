'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, MessagesSquare, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { sendChat } from '@/lib/chat-stream';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Empty, LoadError, PageHeading, Skeleton, panel } from './dashboard-ui';
import { useWorkspace } from './workspace-context';

type BotRow = { id: string; name: string; status: string };
type Thread = { id: string; status: 'open' | 'closed'; created_at: string };
type Message = { id: string; role: 'user' | 'assistant'; content: string; citations?: { id: number; title: string; url: string | null }[] };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Chat testing is unavailable.';

function MessageBubble({ role, text, citations }: { role: Message['role']; text: string; citations?: Message['citations'] }) {
    return <article className={`rounded-xl p-3 ${role === 'user' ? 'bg-primary/10' : 'bg-muted'}`}>
        <p className="mb-1 text-xs font-semibold text-muted-foreground">{role === 'user' ? 'You' : 'Assistant'}</p>
        <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{text}</p>
        {!!citations?.length && <ul aria-label="Retrieved sources" className="mt-2 space-y-1 text-xs">
            {citations.map(source => <li key={source.id}>[{source.id}] {source.url?.startsWith('https://')
                ? <a href={source.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">{source.title}</a>
                : source.title}</li>)}
        </ul>}
    </article>;
}

function Transcript({ path, thread }: { path: string; thread: Thread }) {
    const [rows, setRows] = useState<Message[]>();
    const [partial, setPartial] = useState('');
    const [pendingMessage, setPendingMessage] = useState('');
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const stream = useRef<AbortController | null>(null);
    const messagesPath = `${path}/${thread.id}/messages`;

    const load = useCallback(async (signal?: AbortSignal) => {
        const result = await api<Message[]>(messagesPath, { signal });
        if (!signal?.aborted) setRows(result);
    }, [messagesPath]);
    useEffect(() => {
        const controller = new AbortController();
        void load(controller.signal).catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
        return () => {
            controller.abort();
            stream.current?.abort();
        };
    }, [load]);

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const message = input.trim();
        if (busy || !message || thread.status !== 'open') return;
        const controller = new AbortController();
        stream.current = controller;
        setBusy(true);
        setError('');
        setNotice('');
        setPartial('');
        setPendingMessage(message);
        setInput('');
        try {
            const result = await sendChat(messagesPath, message, controller.signal, delta => setPartial(text => text + delta));
            if (result.limited) setNotice('The reply reached the output limit.');
        } catch (error) {
            if (controller.signal.aborted) setNotice('Response stopped.');
            else setError(errorText(error));
        } finally {
            try { await load(); }
            catch (error) { setError(errorText(error)); }
            setBusy(false);
            setPendingMessage('');
            setPartial('');
            stream.current = null;
        }
    }

    return <section className={`${panel} min-w-0 p-5`}>
        <h2 className="font-semibold">Test transcript</h2>
        <p className="mt-1 text-sm text-muted-foreground">Private to your account in this organization.</p>
        <div className="my-4 max-h-[420px] space-y-3 overflow-y-auto" aria-label="Messages">
            {!rows && !error && <Skeleton label="Loading messages"/>}
            {rows?.map(row => <MessageBubble key={row.id} role={row.role} text={row.content} citations={row.citations}/>)}
            {pendingMessage && <MessageBubble role="user" text={pendingMessage}/>}
            {partial && <MessageBubble role="assistant" text={partial}/>}
            {rows?.length === 0 && !pendingMessage && <p className="py-4 text-sm text-muted-foreground">Send a message in English, Urdu, or Roman Urdu.</p>}
        </div>
        {error && <LoadError message={error} retry={rows === undefined ? () => { setError(''); void load().catch(error => setError(errorText(error))); } : undefined}/>}
        {notice && <p role="status" className="my-2 text-sm text-muted-foreground">{notice}</p>}
        {busy && <p role="status" className="my-2 text-sm text-muted-foreground">Generating a reply…</p>}
        {thread.status === 'open' && <form className="mt-4 space-y-3" onSubmit={submit}>
            <label className="block text-sm font-medium">Test message
                <textarea value={input} onChange={e => setInput(e.target.value)} dir="auto" required maxLength={2000}
                    className="mt-2 min-h-24 w-full rounded-lg border border-border bg-background p-3 text-base"/>
            </label>
            <div className="flex flex-wrap gap-2">
                <Button disabled={busy || !input.trim() || rows === undefined}>Send message</Button>
                {busy && <Button type="button" variant="outline" onClick={() => stream.current?.abort()}>Stop response</Button>}
            </div>
        </form>}
    </section>;
}

function SessionList({ bot, base }: { bot: BotRow; base: string }) {
    const [threads, setThreads] = useState<Thread[]>();
    const [selected, setSelected] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const path = `${base}/${bot.id}/conversations`;

    const refresh = useCallback(async (signal?: AbortSignal) => {
        const data = await api<Thread[]>(path, { signal });
        if (!signal?.aborted) {
            setThreads(data);
            setSelected(id => data.some(row => row.id === id) ? id : data[0]?.id ?? '');
        }
    }, [path]);
    useEffect(() => {
        const controller = new AbortController();
        void refresh(controller.signal).catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
        return () => controller.abort();
    }, [refresh]);
    const thread = threads?.find(row => row.id === selected);

    async function change(close: boolean) {
        if (close && !thread) return;
        setBusy(true);
        setError('');
        try {
            const result = await api<Thread>(close ? `${path}/${thread!.id}/close` : path, { method: close ? 'PATCH' : 'POST' });
            setSelected(result.id);
            await refresh();
        } catch (error) { setError(errorText(error)); }
        finally { setBusy(false); }
    }

    return <>
        {error && <div className="mb-4"><LoadError message={error} retry={() => { setError(''); void refresh().catch(error => setError(errorText(error))); }}/></div>}
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <section className={`${panel} p-5`}><h2 className="font-semibold">Conversations</h2>
                <div className="my-4 flex flex-wrap gap-2">
                    <Button variant="outline" disabled={busy || !threads || bot.status === 'paused'} onClick={() => void change(false)}><Plus size={16}/>New test</Button>
                    {thread?.status === 'open' && <Button variant="ghost" disabled={busy} onClick={() => void change(true)}>Close test</Button>}
                </div>
                {!!threads?.length && <label className="block text-sm font-medium">Saved conversation
                    <select className="mt-2 w-full rounded-lg border border-border bg-card p-2.5" value={selected} onChange={e => setSelected(e.target.value)}>
                        {threads.map(row => <option value={row.id} key={row.id}>{new Date(row.created_at).toLocaleString()} · {row.status}</option>)}
                    </select>
                </label>}
                {threads?.length === 0 && <p className="text-sm text-muted-foreground">No conversations yet.</p>}
            </section>
            {thread ? <Transcript key={`${thread.id}:${thread.status}`} thread={thread} path={path}/> :
                <div className={panel}><Empty icon={MessagesSquare} title="Choose a test conversation" description="Create a test to send messages and save replies."/></div>}
        </div>
    </>;
}

function WebsiteTester({ organizationId, websiteId, websiteName }: { organizationId: string; websiteId: string; websiteName: string }) {
    const base = `/organizations/${organizationId}/websites/${websiteId}/internal-chat/chatbots`;
    const [bots, setBots] = useState<BotRow[]>();
    const [botId, setBotId] = useState('');
    const [mode, setMode] = useState<'create' | 'edit'>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const refresh = useCallback(async (signal?: AbortSignal) => {
        const rows = await api<BotRow[]>(base, { signal });
        if (!signal?.aborted) {
            setBots(rows);
            setBotId(id => rows.some(row => row.id === id) ? id : rows[0]?.id ?? '');
        }
    }, [base]);
    useEffect(() => {
        const controller = new AbortController();
        void refresh(controller.signal).catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
        return () => controller.abort();
    }, [refresh]);
    const bot = bots?.find(row => row.id === botId);

    async function save(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setBusy(true);
        setError('');
        try {
            const saved = await api<BotRow>(mode === 'edit' ? `${base}/${botId}` : base, {
                method: mode === 'edit' ? 'PATCH' : 'POST',
                body: JSON.stringify({
                    name: data.get('name'), instructions: data.get('instructions'), contact: data.get('contact'),
                    dailyTokens: Number(data.get('dailyTokens')), requestsPerMinute: Number(data.get('requestsPerMinute')),
                }),
            });
            setBotId(saved.id);
            await refresh();
            setMode(undefined);
        } catch (error) { setError(errorText(error)); }
        finally { setBusy(false); }
    }

    if (!bots) return error
        ? <LoadError message={error} retry={() => { setError(''); void refresh().catch(error => setError(errorText(error))); }}/>
        : <Skeleton label="Loading chatbots"/>;

    return <div className="space-y-4">
        <section className={`${panel} flex flex-wrap items-end gap-3 p-5`}>
            <label className="block min-w-0 flex-1 text-sm font-medium">Chatbots for {websiteName}
                <select className="mt-2 block w-full max-w-sm rounded-lg border border-border bg-card p-2.5" value={botId} disabled={busy} onChange={e => { setBotId(e.target.value); setMode(undefined); }}>
                    {!bots.length && <option value="">No chatbots configured</option>}
                    {bots.map(row => <option value={row.id} key={row.id}>{row.name} · {row.status}</option>)}
                </select>
            </label>
            <Button variant="outline" disabled={busy} onClick={() => setMode('create')}><Plus size={16}/>Add chatbot</Button>
            {bot && bot.status !== 'paused' && <Button variant="outline" disabled={busy} onClick={() => setMode('edit')}>Configure</Button>}
        </section>
        {error && <LoadError message={error}/>}
        {mode && <form onSubmit={save} key={mode} className={`${panel} space-y-4 p-5`}>
            <h2 className="font-semibold">{mode === 'edit' ? 'Replace test settings' : 'New test chatbot'}</h2>
            <p className="text-sm text-muted-foreground">Enter only approved business information. Saving replaces the current instructions, contact, and limits.</p>
            <label className="block text-sm font-medium">Name<Input name="name" defaultValue={mode === 'edit' ? bot?.name : ''} required minLength={2} maxLength={120} className="mt-2"/></label>
            <label className="block text-sm font-medium">Business instructions<textarea name="instructions" maxLength={3000} rows={4} className="mt-2 block w-full rounded-lg border border-border bg-background p-2"/></label>
            <label className="block text-sm font-medium">Approved human contact<Input name="contact" maxLength={240} className="mt-2"/></label>
            <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm font-medium">Daily token reservation limit<Input type="number" name="dailyTokens" min={1000} max={1000000} defaultValue={100000} required className="mt-2"/></label>
                <label className="block text-sm font-medium">Requests per minute<Input type="number" name="requestsPerMinute" min={1} max={10} defaultValue={3} required className="mt-2"/></label>
            </div>
            <div className="flex flex-wrap gap-2"><Button disabled={busy}>Save settings</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => setMode(undefined)}>Cancel</Button></div>
        </form>}
        {bot && <SessionList key={bot.id} bot={bot} base={base}/>}
    </div>;
}

export function ChatTesting() {
    const w = useWorkspace();
    return <>
        <PageHeading title="Chatbots" description="Configure and test assistants privately in development."/>
        {w.organizationError || w.websiteError ? <LoadError message={w.organizationError || w.websiteError} retry={w.organizationError ? w.reloadOrganizations : w.reloadWebsites}/>
            : w.organizationLoading || w.websiteLoading ? <Skeleton/> :
            w.website ? <WebsiteTester key={`${w.organizationId}:${w.website.id}`} organizationId={w.organizationId} websiteId={w.website.id} websiteName={w.website.name}/>
                : <div className={panel}><Empty icon={Bot} title="Select a website" description="Use the website switcher to choose a registered website for private testing."/></div>}
    </>;
}
