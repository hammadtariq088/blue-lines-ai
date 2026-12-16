'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Bell } from 'lucide-react';
import { notificationTypes } from '@blue-lines/shared';
import { Button } from './ui/button';
import { useWorkspace } from './workspace-context';
import { caption, dateTime, patch, quiet, supportPath, useStaffData } from './support-common';

const labels = {
    new_lead: 'New lead', handover: 'Human support requested', customer_message: 'New customer message',
    assignment: 'Conversation assigned to you', follow_up: 'Lead follow-up due', knowledge_failure: 'Knowledge ingestion failed', usage_limit: 'AI usage limit reached',
};
type Note = { id: string; kind: keyof typeof labels; resource_id: string; website_id: string | null; created_at: string; read_at: string | null };
type Result = { canManage: boolean; unread: number; items: Note[]; preferences: Partial<Record<Note['kind'], boolean>> };
function destination(note: Note) {
    if (note.kind === 'new_lead' || note.kind === 'follow_up') return '/leads?lead=' + note.resource_id;
    if (note.kind === 'knowledge_failure') return '/knowledge-base#source-' + note.resource_id;
    if (note.kind === 'usage_limit') return '/analytics?usage=' + note.resource_id;
    return '/conversations?conversation=' + note.resource_id;
}

export function SupportNotifications() {
    const { organizationId, chooseWebsite } = useWorkspace();
    return <Notifications key={organizationId} organizationId={organizationId} chooseWebsite={chooseWebsite}/>;
}
function Notifications({ organizationId, chooseWebsite }: { organizationId: string; chooseWebsite: (id: string) => void }) {
    const path = organizationId ? supportPath(organizationId) + '/notifications' : '';
    const result = useStaffData<Result>(path, 25000);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    async function update(body: object) {
        if (!path) return;
        setBusy(true); setError('');
        try { await patch(path, body); result.refresh(); }
        catch (cause) { setError((cause as Error).message); }
        finally { setBusy(false); }
    }
    return <details className="relative" onKeyDown={event => {
        if (event.key === 'Escape') {
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
        }
    }}>
        <summary aria-label={'Notifications' + (result.data?.unread ? ' (' + result.data.unread + ' unread)' : '')}
            className="relative grid size-10 cursor-pointer list-none place-items-center rounded-lg hover:bg-muted [&::-webkit-details-marker]:hidden">
            <Bell size={19}/>
            {Boolean(result.data?.unread) && <span className="absolute right-0 top-0 rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                {Math.min(result.data?.unread ?? 0, 99)}{(result.data?.unread ?? 0) > 99 ? '+' : ''}</span>}
        </summary>
        <section aria-label="Workspace notifications" className="absolute right-0 z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] space-y-3 rounded-xl border border-border bg-card p-3 shadow-xl">
            <div className="flex items-center justify-between gap-2"><h2 className="font-semibold">Notifications</h2>
                {Boolean(result.data?.unread) && <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => void update({ action: 'read_all' })}>Mark all read</Button>}</div>
            {(error || result.error) && <p role="alert" className={quiet}>{error || result.error}</p>}
            {!organizationId && <p className={quiet}>Select an organization.</p>}
            {path && !result.data && !result.error && <p role="status" className={quiet}>Loading notifications…</p>}
            {result.data?.items.length === 0 && <p className={quiet}>You have no notifications.</p>}
            <ul className="max-h-72 divide-y divide-border overflow-auto">
                {result.data?.items.map(note => <li key={note.id} className="flex items-center justify-between gap-2 py-2">
                    <Link href={destination(note)} className={'min-w-0 text-sm hover:underline ' + (note.read_at ? '' : 'font-semibold text-primary')}
                        onClick={event => {
                            const menu = event.currentTarget.closest('details'); if (menu) menu.open = false;
                            chooseWebsite(note.website_id ?? '');
                            if (!note.read_at) void update({ action: 'read', id: note.id });
                        }}>
                        {labels[note.kind]}<span className={caption + ' block'}>{dateTime(note.created_at)}</span></Link>
                    {!note.read_at && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void update({ action: 'read', id: note.id })}>Read</Button>}
                </li>)}
            </ul>
            {result.data && <details className="border-t border-border pt-2 text-sm"><summary className="cursor-pointer">Preferences</summary>
                <fieldset className="mt-2 space-y-1" disabled={busy}>{notificationTypes.filter(kind => result.data?.canManage || !['usage_limit','knowledge_failure'].includes(kind)).map(kind => <label key={kind} className="flex items-center gap-2">
                    <input type="checkbox" checked={result.data?.preferences[kind] !== false} onChange={event => void update({ action: 'preference', kind, enabled: event.target.checked })}/>
                    {labels[kind]}</label>)}</fieldset>
            </details>}
        </section>
    </details>;
}
