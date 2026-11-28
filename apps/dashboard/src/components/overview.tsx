'use client';

import Link from 'next/link';
import { Building2, Globe2, Activity, BarChart3, Plug, CalendarDays } from 'lucide-react';
import { Button } from './ui/button';
import { Empty, LoadError, PageHeading, Skeleton, panel } from './dashboard-ui';
import { useWorkspace } from './workspace-context';
import { registrationMonths } from '@/lib/dashboard-data';

export function Overview({ analytics = false }: { analytics?: boolean }) {
    const w = useWorkspace();
    if (w.organizationError || w.websiteError) return <>
        <PageHeading title={analytics ? 'Analytics' : 'Overview'} description="Review registrations and activity for your workspace."/>
        <LoadError message={w.organizationError || w.websiteError} retry={w.organizationError ? w.reloadOrganizations : w.reloadWebsites}/>
    </>;
    if (w.organizationLoading || w.websiteLoading) return <><PageHeading title={analytics ? 'Analytics' : 'Overview'} description="Review registrations and activity for your workspace."/><Skeleton/></>;
    const sites = w.website ? [w.website] : w.websites;
    const scope = w.website?.name ?? w.organization?.name ?? 'Workspace';
    const months = registrationMonths(sites, new Date());
    const maxCount = Math.max(1, ...months.map(month => month.count));
    return <>
        <PageHeading title={analytics ? 'Analytics' : 'Overview'} description={analytics ? 'Track website registrations for the selected scope.' : 'Monitor your organizations and registered websites in one place.'}
            action={<Button asChild variant="outline"><Link href="/websites"><Globe2 size={16}/>Website directory</Link></Button>}/>
        {!analytics && <section className="workspace-hero mb-6 rounded-2xl px-6 py-8 text-white sm:px-8">
            <div className="relative"><p className="text-sm font-medium text-blue-100">Current workspace</p><h2 className="mt-2 max-w-xl break-words text-2xl font-semibold tracking-tight sm:text-3xl">{scope}</h2>
                <p className="mt-3 max-w-md text-sm leading-relaxed text-blue-100">Manage website registrations and prepare your workspace for future chatbot deployment.</p>
                <Button asChild className="mt-5 bg-white text-[#183978] hover:bg-blue-50"><Link href={w.organization ? '/websites' : '/organizations'}>{w.organization ? 'Manage websites' : 'Manage organizations'}</Link></Button></div>
        </section>}
        <section aria-label="Workspace metrics" className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {[
                { label: 'Accessible organizations', value: w.organizations.length, note: 'Across your account', icon: Building2 },
                { label: 'Registered websites', value: sites.length, note: w.website ? 'Selected website' : 'In the active organization', icon: Globe2 },
                { label: 'Conversation analytics', value: 'Unavailable', note: 'Chatbot runtime is not configured', icon: Activity },
            ].map(({ label, value, note, icon: Icon }) => <article key={label} className={`${panel} p-5`}>
                <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium text-muted-foreground">{label}</p><Icon size={18} className="text-primary" aria-hidden="true"/></div>
                <p className="my-2 text-2xl font-semibold tracking-tight">{value === 100 && label !== 'Conversation analytics' ? '100 loaded' : value}</p>
                <p className="text-xs text-muted-foreground">{note}</p>
            </article>)}
        </section>
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
            <section className={`${panel} min-w-0 p-5 sm:p-6`}>
                <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Website registrations</h2><span className="flex items-center gap-1.5 text-xs text-muted-foreground"><CalendarDays size={14} aria-hidden="true"/>Last 6 calendar months · UTC</span></div>
                <p className="mt-2 text-sm text-muted-foreground">Creation dates of websites currently shown in this scope.</p>
                {months.some(m => m.count > 0) ? <ol className="mt-6 grid grid-cols-6 gap-1 sm:gap-3" aria-label="Registrations by month">
                    {months.map(m => <li key={m.key} className="flex min-w-0 flex-col items-center justify-end gap-2">
                        <div className="flex h-32 w-full flex-col items-center justify-end gap-1 rounded-t-lg bg-muted/50 px-1" aria-hidden="true">
                            <span className="text-xs font-semibold">{m.count}</span>
                            <span className="w-full max-w-10 rounded-t-md bg-primary" style={{ height: `${m.count / maxCount * 76}%` }}/>
                        </div><span className="text-xs text-muted-foreground">{m.label}<span className="sr-only">: {m.count} registrations</span></span>
                    </li>)}
                </ol> : <Empty icon={BarChart3} title="No registrations in this period" description="Registered websites with creation dates in this period will appear here."/>}
            </section>
            <section className={`${panel} min-w-0 p-5 sm:p-6`}>
                <h2 className="font-semibold">{analytics ? 'Runtime metrics' : 'Recently registered'}</h2>
                {analytics ? <Empty icon={Plug} title="Analytics not configured" description="Conversation, lead, and usage measurements require a connected chatbot runtime."/> : sites.length ? <ul className="mt-3 divide-y divide-border">
                    {[...sites].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 4).map(site => <li key={site.id} className="flex min-w-0 items-center gap-3 py-3">
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Globe2 size={16} aria-hidden="true"/></span>
                        <div className="min-w-0"><p className="truncate text-sm font-medium">{site.name}</p><p className="truncate text-xs text-muted-foreground">{site.url}</p></div>
                    </li>)}
                </ul> : <Empty icon={Globe2} title="No registered websites" description="Register a website to see it here."/>}
            </section>
        </div>
    </>;
}
