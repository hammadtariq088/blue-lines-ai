'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Inbox, MessagesSquare, Send, UserRound } from 'lucide-react';
import { conversationStatuses, type ConversationAction, type LeadFields, type SourceCitation } from '@blue-lines/shared';
import { apiFetch } from '@/lib/api';
import { ChatAnswer, ChatSources } from './chat-answer';
import { Button } from './ui/button';
import { Empty, LoadError, PageHeading, panel } from './dashboard-ui';
import { ActivityList, agentName, agentOptions, botOptions, caption, dateTime, display, inputStyle, Pager, patch,
    query, quiet, Select, StaffScope, tagsFrom, useDebouncedSearch, useStaffData, type ActivityRow, type SocketScope } from './support-common';

type Row = { id: string; status: string; handling: string; assigned_to: string | null; bot_name: string; site_name: string;
    last_activity_at: string; preview: string | null; visitor_name: string | null; unread: number; channel: 'customer' | 'test' };
type Thread = Omit<Row, 'preview' | 'visitor_name' | 'unread'> & {
    created_at: string; handover_at: string | null; tags: string[]; streaming: boolean;
    messages: { id: string; role: string; content: string; citations: SourceCitation[]; created_at: string; delivery: string }[];
    lead: { id: string; name: string | null; email: string | null; fields: LeadFields } | null; activity: ActivityRow[];
};
const initial = { channel: 'customer', status: '', handling: '', agent: '', unread: '', search: '', from: '', to: '', bot: '' };
const visitor = (row: Row) => row.channel === 'test' ? 'Private test' : row.visitor_name || 'Visitor ' + row.id.slice(0, 8);

export function ConversationsInbox() {
    return <>
        <PageHeading title="Conversations" description="Review visitor messages, coordinate support, and open your private chatbot tests."/>
        <StaffScope>{scope => <InboxView key={scope.base + '/' + scope.website} {...scope}/>}</StaffScope>
    </>;
}

function InboxView({ base, website, config }: SocketScope) {
    const [filters, setFilters] = useState(initial);
    const [page, setPage] = useState(0);
    const [selected, setSelected] = useState('');
    const selectedFromLink = useSearchParams().get('conversation');
    useEffect(() => { if (selectedFromLink) setSelected(selectedFromLink); }, [selectedFromLink]);
    const search = useDebouncedSearch(filters.search);
    const list = useStaffData<Row[]>(base + '/conversations' + query({ ...filters, search, website, page }), 12000);
    function change(key: keyof typeof initial, value: string) {
        setFilters(current => ({ ...current, [key]: value }));
        setPage(0);
        if (key === 'channel' || key === 'bot') setSelected('');
    }
    return <>
        <section className={panel + ' mb-4 grid grid-cols-2 gap-3 p-4 lg:grid-cols-4'} aria-label="Conversation filters">
            <label className="space-y-1"><span className={caption}>Search</span>
                <input className={inputStyle} value={filters.search} maxLength={120} onChange={e => change('search', e.target.value)} placeholder="Visitor, message, chatbot"/></label>
            <Select label="Channel" value={filters.channel} change={value => change('channel', value)}
                options={[{ id: 'customer', name: 'Customer conversations' }, { id: 'test', name: 'My private tests' }]}/>
            <Select label="Chatbot" value={filters.bot} change={value => change('bot', value)} options={botOptions(config, website)} placeholder="All chatbots"/>
            <Select label="Status" value={filters.status} change={value => change('status', value)} options={conversationStatuses} placeholder="Any status"/>
            <Select label="Handling" value={filters.handling} change={value => change('handling', value)} options={[
                { id: 'ai', name: 'AI handled' }, { id: 'human', name: 'Human handled' }, { id: 'requested', name: 'Agent requested' }]} placeholder="Any handling"/>
            <Select label="Assigned agent" value={filters.agent} change={value => change('agent', value)} options={agentOptions(config)} placeholder="Any agent"/>
            <label className="space-y-1"><span className={caption}>Created from (UTC)</span><input value={filters.from} type="date" className={inputStyle} onChange={e => change('from', e.target.value)}/></label>
            <label className="space-y-1"><span className={caption}>Created through (UTC)</span><input value={filters.to} type="date" className={inputStyle} onChange={e => change('to', e.target.value)}/></label>
            <label className="col-span-full flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(filters.unread)} onChange={e => change('unread', e.target.checked ? 'true' : '')}/>Unread only</label>
        </section>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(230px,1fr)_minmax(0,2.9fr)]">
            <section className={panel + (selected ? ' hidden lg:block' : '')} aria-label="Conversation list">
                <div className="flex items-center gap-2 border-b border-border p-4 font-semibold"><Inbox size={18}/>Inbox</div>
                {list.error && <LoadError message={list.error} retry={list.refresh}/>}
                {!list.data && !list.error && <p className={quiet + ' p-4'} role="status">Loading conversations…</p>}
                {list.data?.length === 0 && <Empty icon={MessagesSquare} title="No conversations" description="Conversations in this scope will appear here."/>}
                <ul className="max-h-[640px] divide-y divide-border overflow-auto">
                    {list.data?.slice(0, 25).map(row => <li key={row.id}>
                        <button className={'w-full px-4 py-3.5 text-start hover:bg-muted ' + (row.id === selected ? 'bg-primary/10' : '')}
                            type="button" aria-pressed={row.id === selected} onClick={() => setSelected(row.id)}>
                            <span className="flex items-center justify-between gap-2 text-sm font-semibold"><span className="truncate">{visitor(row)}</span>
                                {row.unread > 0 && <span className="rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground" aria-label={row.unread + ' unread'}>{row.unread}</span>}</span>
                            <span className={caption + ' block truncate'}>{row.site_name} · {row.bot_name}</span>
                            <span className="my-1 block truncate text-sm">{row.preview ?? 'No messages yet'}</span>
                            <span className={caption + ' block'}>{display(row.status)} · {agentName(config.agents, row.assigned_to)}</span>
                            <time className={caption} dateTime={row.last_activity_at}>{dateTime(row.last_activity_at)}</time>
                        </button>
                    </li>)}
                </ul>
                {list.data && (page > 0 || list.data.length > 25) && <div className="p-3"><Pager page={page} change={setPage} more={list.data.length > 25}/></div>}
            </section>
            {selected
                ? <Transcript key={selected} base={base} id={selected} website={website} bot={filters.bot} config={config}
                    back={() => setSelected('')} refreshList={list.refresh}/>
                : <section className={panel + ' hidden lg:block'}><Empty icon={MessagesSquare} title="Select a conversation" description="The transcript and visitor profile appear here."/></section>}
        </div>
    </>;
}

function Transcript({ base, id, website, bot, config, back, refreshList }: SocketScope & { id: string; bot: string;
    back: () => void; refreshList: () => void }) {
    const path = base + '/conversations/' + id;
    const [page, setPage] = useState(0);
    const [draft, setDraft] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const delivery = useRef<{ message: string; requestId: string } | undefined>(undefined);
    const bottom = useRef<HTMLDivElement>(null);
    const mark = useRef('');
    const detail = useStaffData<Thread>(path + query({ website, bot, page }), page === 0 ? 5000 : 0);
    const thread = detail.data;
    const lastMessage = thread?.messages.at(-1)?.id;
    const actionable = thread?.channel === 'customer' && (!thread.assigned_to || thread.assigned_to === config.userId || config.canManage);
    useEffect(() => {
        if (!page && lastMessage) bottom.current?.scrollIntoView({ block: 'nearest' });
    }, [lastMessage, page]);
    useEffect(() => {
        if (page || thread?.channel !== 'customer' || !lastMessage || mark.current === lastMessage) return;
        mark.current = lastMessage;
        void patch(path + query({ website, bot }), { action: 'read', upTo: lastMessage }).catch(() => { mark.current = ''; });
    }, [page, path, website, bot, lastMessage, thread?.channel]);

    async function act(body: ConversationAction) {
        setError('');
        setBusy(true);
        try {
            await patch(path + query({ website, bot }), body);
            if (body.action === 'message') { setDraft(''); delivery.current = undefined; setPage(0); }
            if (body.action === 'delete') back();
            detail.refresh();
            refreshList();
        } catch (cause) { setError((cause as Error).message); }
        finally { setBusy(false); }
    }
    async function exportThread() {
        setError('');
        try {
            const response = await apiFetch(path + '/export' + query({ website, bot }));
            const url = URL.createObjectURL(await response.blob());
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = 'conversation-' + id + '.json';
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (cause) { setError((cause as Error).message); }
    }

    return <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(225px,1fr)]">
        <section className={panel + ' min-w-0'} aria-label="Transcript">
            <div className="flex flex-wrap items-center gap-3 border-b border-border p-4">
                <Button type="button" variant="outline" size="sm" onClick={back}>Back to inbox</Button>
                <div><h2 className="font-semibold">{thread?.channel === 'test' ? 'Private chatbot test' : thread?.lead?.name || 'Conversation'}</h2>
                    {thread && <p className={caption}>{thread.site_name} · {thread.bot_name}</p>}</div>
            </div>
            {(error || detail.error) && <div className="p-3"><LoadError message={error || detail.error || ''} retry={detail.refresh}/></div>}
            {!thread ? <p className={quiet + ' p-4'}>Loading transcript…</p> : <>
                {(page > 0 || thread.messages.length === 40) && <div className="p-3">
                    <Pager page={page} change={setPage} more={thread.messages.length === 40}/><p className={caption + ' mt-1 text-center'}>Most recent messages start on page one.</p></div>}
                <div className="max-h-[560px] min-h-[280px] space-y-4 overflow-y-auto p-4" role="region" aria-label="Conversation messages" tabIndex={0}>
                    {thread.messages.length === 0 && <p className={quiet}>No messages yet.</p>}
                    {thread.messages.map(message => <article key={message.id} className={'max-w-[94%] rounded-xl px-3 py-2.5 ' +
                        (message.role === 'user' ? 'ms-auto bg-primary/10' : message.role === 'agent' ? 'border border-primary/30 bg-card' : 'bg-muted')}>
                        <p className={caption + ' mb-1'}>{message.role === 'user' ? 'Visitor' : message.role === 'agent' ? 'Human agent' : display(message.role)} · {dateTime(message.created_at)}</p>
                        {message.role === 'assistant' || message.role === 'agent' ? <ChatAnswer text={message.content}/>
                            : <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{message.content}</p>}
                        {message.citations.length > 0 && <details className="mt-1 text-xs"><summary>Knowledge sources</summary><ChatSources citations={message.citations}/></details>}
                        {message.role === 'agent' && <p className={caption + ' mt-1'}>Saved</p>}
                    </article>)}
                    <div ref={bottom}/>
                </div>
                <p role="status" className={caption + ' px-4 pb-2'}>{thread.streaming ? 'Assistant is replying…' : thread.handling === 'requested' ? 'Visitor asked for an agent.' : ''}</p>
                {thread.channel === 'customer' && thread.handling === 'human' && thread.assigned_to === config.userId && ['open', 'pending'].includes(thread.status) &&
                    <form className="flex items-end gap-2 border-t border-border p-3" onSubmit={event => {
                        event.preventDefault();
                        const message = draft.trim();
                        if (!message) return;
                        if (delivery.current?.message !== message) delivery.current = { message, requestId: crypto.randomUUID() };
                        void act({ action: 'message', ...delivery.current });
                    }}><label className="min-w-0 flex-1 space-y-1"><span className={caption}>Reply as human agent</span>
                        <textarea rows={2} className={inputStyle} maxLength={4000} value={draft} onChange={e => setDraft(e.target.value)} required/></label>
                        <Button type="submit" disabled={busy || !draft.trim()}><Send size={15}/>Send</Button>
                    </form>}
            </>}
        </section>
        {thread && <aside className={panel + ' space-y-4 p-4'} aria-label="Visitor profile and actions">
            <h2 className="flex items-center gap-2 font-semibold"><UserRound size={18}/>Conversation details</h2>
            <dl className="space-y-2 text-sm">
                <div><dt className={caption}>{thread.channel === 'test' ? 'Channel' : 'Visitor'}</dt><dd>{thread.channel === 'test' ? 'Private chatbot test' : thread.lead?.name || 'Visitor ' + id.slice(0, 8)}</dd></div>
                {thread.lead && <div><dt className={caption}>Contact</dt><dd className="break-words">{[thread.lead.email, thread.lead.fields.phone, thread.lead.fields.whatsapp].filter(Boolean).join(' · ') || 'No contact details shared'}</dd>
                    <dd><Link href={'/leads?lead=' + thread.lead.id} className="text-primary underline">Open related lead</Link></dd></div>}
                <div><dt className={caption}>Created</dt><dd>{dateTime(thread.created_at)}</dd></div>
                <div><dt className={caption}>Status and handling</dt><dd>{display(thread.status)} · {display(thread.handling)}</dd></div>
                {thread.handover_at && <div><dt className={caption}>First handover</dt><dd>{dateTime(thread.handover_at)}</dd></div>}
                <div><dt className={caption}>Assigned agent</dt><dd>{agentName(config.agents, thread.assigned_to)}</dd></div>
            </dl>
            {thread.channel === 'customer' && <fieldset disabled={busy} className="space-y-4">
                {actionable && <>
                    <Select label="Status" value={thread.status} options={conversationStatuses} change={status => void act({ action: 'status', status: status as typeof conversationStatuses[number] })}/>
                    <Select label="Assign agent" value={thread.assigned_to ?? ''} options={agentOptions(config)} placeholder="Unassigned"
                        change={agent => void act({ action: 'assign', agent: agent || null })}/>
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" disabled={['resolved','closed'].includes(thread.status) || (thread.assigned_to === config.userId && thread.handling === 'human')}
                            onClick={() => void act({ action: 'takeover' })}>Take over</Button>
                        <Button type="button" size="sm" variant="outline" disabled={thread.handling === 'ai'} onClick={() => void act({ action: 'return_ai' })}>Return to AI</Button>
                    </div>
                    <form key={thread.tags.join(',')} className="space-y-2" onSubmit={e => {
                        e.preventDefault(); void act({ action: 'tags', tags: tagsFrom(String(new FormData(e.currentTarget).get('tags') ?? '')) });
                    }}><label className="block space-y-1"><span className={caption}>Tags (comma separated)</span><input className={inputStyle} name="tags" defaultValue={thread.tags.join(', ')} maxLength={500}/></label>
                        <Button variant="outline" type="submit" size="sm">Save tags</Button></form>
                </>}
                <form className="space-y-2" onSubmit={async e => { e.preventDefault(); const form = e.currentTarget;
                    const note = String(new FormData(form).get('note') ?? '').trim();
                    if (note) { await act({ action: 'note', note }); form.reset(); }
                }}><label className="block space-y-1"><span className={caption}>Internal note</span><textarea className={inputStyle} rows={2} name="note" maxLength={2000} required/></label>
                    <Button variant="outline" type="submit" size="sm">Add note</Button></form>
                {config.canManage && <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" onClick={() => void exportThread()}>Export transcript</Button>
                    <Button type="button" variant="destructive" size="sm" onClick={() => {
                        if (window.confirm('Permanently delete this conversation and its messages?')) void act({ action: 'delete' });
                    }}>Delete conversation</Button></div>}
                <h3 className="text-sm font-semibold">Activity</h3><ActivityList items={thread.activity} agents={config.agents}/>
            </fieldset>}
        </aside>}
    </div>;
}
