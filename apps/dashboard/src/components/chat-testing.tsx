'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MessagesSquare, Plus } from 'lucide-react';
import type { RetrievalReport, SourceCitation } from '@blue-lines/shared';
import { api } from '@/lib/api';
import { sendChat } from '@/lib/chat-stream';
import { Button } from './ui/button';
import { AiUsage } from './ai-usage';
import { ChatAnswer, ChatSources } from './chat-answer';
import { Empty, LoadError, Skeleton, panel } from './dashboard-ui';
import { RetrievalDiagnostics } from './retrieval-diagnostics';

type BotRow = { id: string; name: string; status: string };
type Thread = { id: string; status: 'open' | 'closed'; created_at: string };
type Message = { id: string; role: 'user' | 'assistant'; content: string; citations?: SourceCitation[] };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Chat testing is unavailable.';

function MessageBubble({ role, text, citations, missingReply }: {
    role: Message['role']; text: string; citations?: Message['citations']; missingReply?: boolean;
}) {
    return <article className={`rounded-xl p-3 ${role === 'user' ? 'bg-primary/10' : 'bg-muted'}`}>
        <p className="mb-1 text-xs font-semibold text-muted-foreground">{role === 'user' ? 'You' : 'Assistant'}</p>
        {role === 'assistant' ? <ChatAnswer text={text}/> : <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{text}</p>}
        {missingReply && <p className="mt-2 text-xs text-muted-foreground">No saved assistant reply yet.</p>}
        {!!citations?.length && <ChatSources citations={citations}/>}
    </article>;
}

function Transcript({ path, thread, onSettled, onRetrieval }: {
    path: string; thread: Thread; onSettled: () => void; onRetrieval: (report?: RetrievalReport) => void;
}) {
    const [rows, setRows] = useState<Message[]>();
    const [partial, setPartial] = useState('');
    const [pendingMessage, setPendingMessage] = useState('');
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [reloadError, setReloadError] = useState('');
    const [notice, setNotice] = useState('');
    const stream = useRef<AbortController | null>(null);
    const messages = useRef<HTMLDivElement | null>(null);
    const messagesPath = `${path}/${thread.id}/messages`;

    const load = useCallback(async (signal?: AbortSignal) => {
        const result = await api<Message[]>(messagesPath, { signal });
        if (!signal?.aborted) {
            setRows(result);
            setPendingMessage('');
            setPartial('');
            setReloadError('');
        }
    }, [messagesPath]);
    useEffect(() => {
        const controller = new AbortController();
        void load(controller.signal).catch(error => { if (!controller.signal.aborted) setReloadError(errorText(error)); });
        return () => {
            controller.abort();
            stream.current?.abort();
        };
    }, [load]);
    useEffect(() => {
        if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
    }, [rows, pendingMessage, partial]);

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const message = input.trim();
        if (busy || !message || thread.status !== 'open') return;
        const controller = new AbortController();
        stream.current = controller;
        setBusy(true);
        setError('');
        setNotice('');
        onRetrieval();
        setPartial('');
        setPendingMessage(message);
        setInput('');
        try {
            const result = await sendChat(messagesPath, message, controller.signal, delta => setPartial(text => text + delta), onRetrieval);
            if (result.limited) setNotice('The reply reached the output limit.');
        } catch (error) {
            setPartial('');
            if (controller.signal.aborted) setNotice('Response stopped.');
            else setError(errorText(error));
        } finally {
            try { await load(); }
            catch (error) { setReloadError(errorText(error)); }
            setBusy(false);
            stream.current = null;
            onSettled();
        }
    }

    return <section className={`${panel} min-w-0 p-5`}>
        <h2 className="font-semibold">Test transcript</h2>
        <p className="mt-1 text-sm text-muted-foreground">Private to your account in this organization.</p>
        <div ref={messages} className="my-4 max-h-[420px] space-y-3 overflow-y-auto" aria-label="Messages">
            {!rows && !reloadError && <Skeleton label="Loading messages"/>}
            {rows?.map((row, index) => <MessageBubble key={row.id} role={row.role} text={row.content} citations={row.citations}
                missingReply={row.role === 'user' && (rows[index + 1]?.role === 'user' || (index === rows.length - 1 && !busy && !reloadError))}/>)}
            {pendingMessage && <MessageBubble role="user" text={pendingMessage}/>}
            {partial && <MessageBubble role="assistant" text={partial}/>}
            {rows?.length === 0 && !pendingMessage && <p className="py-4 text-sm text-muted-foreground">Send a message in English, Urdu, or Roman Urdu.</p>}
        </div>
        {error && <LoadError message={error}/>}
        {reloadError && <LoadError message={reloadError} retry={() => void load().catch(error => setReloadError(errorText(error)))}/>}
        {notice && <p role="status" className="my-2 text-sm text-muted-foreground">{notice}</p>}
        {busy && <p role="status" className="my-2 text-sm text-muted-foreground">Generating a reply…</p>}
        {thread.status === 'open' && <form className="mt-4 space-y-3" onSubmit={submit}>
            <label className="block text-sm font-medium">Test message
                <textarea value={input} onChange={e => setInput(e.target.value)} dir="auto" required maxLength={2000}
                    className="mt-2 min-h-24 w-full rounded-lg border border-border bg-background p-3 text-base"/>
            </label>
            <div className="flex flex-wrap gap-2">
                <Button disabled={busy || !input.trim() || rows === undefined || Boolean(reloadError)}>Send message</Button>
                {busy && <Button type="button" variant="outline" onClick={() => stream.current?.abort()}>Stop response</Button>}
            </div>
        </form>}
    </section>;
}

export function SessionList({ bot, base }: { bot: BotRow; base: string }) {
    const [threads, setThreads] = useState<Thread[]>();
    const [selected, setSelected] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [usageRevision, setUsageRevision] = useState(0);
    const [lastRetrieval, setLastRetrieval] = useState<{ threadId: string; report: RetrievalReport }>();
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
            {thread ? <Transcript key={`${thread.id}:${thread.status}`} thread={thread} path={path}
                onRetrieval={report => setLastRetrieval(report ? { threadId: thread.id, report } : undefined)}
                onSettled={() => setUsageRevision(value => value + 1)}/> :
                <div className={panel}><Empty icon={MessagesSquare} title="Choose a test conversation" description="Create a test to send messages and save replies."/></div>}
        </div>
        <RetrievalDiagnostics path={`${base}/${bot.id}/retrieval`}
            report={lastRetrieval?.threadId === thread?.id ? lastRetrieval?.report : undefined}/>
        <AiUsage path={`${base}/${bot.id}/usage`} revision={usageRevision}/>
    </>;
}
