'use client';

import Link from 'next/link';
import { Building2, Globe2, Activity, BarChart3, CalendarDays } from 'lucide-react';
import { Button } from './ui/button';
import { Empty, LoadError, PageHeading, Skeleton, panel } from './dashboard-ui';
import { useWorkspace } from './workspace-context';
import { RegistrationChart } from './registration-chart';
import { utcRange } from '@/lib/analytics-dates';
import { query, supportPath, useStaffData } from './support-common';
import { registrationMonths } from '@/lib/dashboard-data';

export function Overview() {
    const w = useWorkspace();
    const analytics = useStaffData<{ totals: { conversations: number } }>(w.organizationId
        ? supportPath(w.organizationId) + '/analytics' + query({ website: w.website?.id, ...utcRange(30) }) : '');
    if (w.organizationError || w.websiteError) return <>
        <PageHeading title="Overview" description="Review registrations and activity for your workspace."/>
        <LoadError message={w.organizationError || w.websiteError} retry={w.organizationError ? w.reloadOrganizations : w.reloadWebsites}/>
    </>;
    if (w.organizationLoading || w.websiteLoading) return <><PageHeading title="Overview" description="Review registrations and activity for your workspace."/><Skeleton/></>;
    const sites = w.website ? [w.website] : w.websites;
    const scope = w.website?.name ?? w.organization?.name ?? 'Workspace';
    const months = registrationMonths(sites, new Date());
    return <>
        <PageHeading title="Overview" description="Monitor your organizations and registered websites in one place."
            action={<Button asChild variant="outline"><Link href="/websites"><Globe2 size={16}/>Website directory</Link></Button>}/>
        <section className="workspace-hero mb-6 rounded-2xl px-6 py-8 text-white sm:px-8">
            <div className="relative"><p className="text-sm font-medium text-blue-100">Current workspace</p><h2 className="mt-2 max-w-xl break-words text-2xl font-semibold tracking-tight sm:text-3xl">{scope}</h2>
                <p className="mt-3 max-w-md text-sm leading-relaxed text-blue-100">Manage website registrations and prepare your workspace for future chatbot deployment.</p>
                <Button asChild className="mt-5 bg-white text-[#183978] hover:bg-blue-50"><Link href={w.organization ? '/websites' : '/organizations'}>{w.organization ? 'Manage websites' : 'Manage organizations'}</Link></Button></div>
        </section>
        <section aria-label="Workspace metrics" className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {[
                { label: 'Accessible organizations', value: w.organizations.length, note: 'Across your account', icon: Building2 },
                { label: 'Registered websites', value: sites.length, note: w.website ? 'Selected website' : 'In the active organization', icon: Globe2 },
                { label: 'Customer conversations', value: analytics.data?.totals.conversations ?? '—', note: 'Last 30 days · UTC', icon: Activity },
            ].map(({ label, value, note, icon: Icon }) => <article key={label} className={`${panel} p-5`}>
                <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium text-muted-foreground">{label}</p><Icon size={18} className="text-primary" aria-hidden="true"/></div>
                <p className="my-2 text-2xl font-semibold tracking-tight">{value === 100 && label !== 'Customer conversations' ? '100 loaded' : value}</p>
                <p className="text-xs text-muted-foreground">{note}</p>
            </article>)}
        </section>
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
            <section className={`${panel} min-w-0 p-5 sm:p-6`}>
                <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Website registrations</h2><span className="flex items-center gap-1.5 text-xs text-muted-foreground"><CalendarDays size={14} aria-hidden="true"/>Last 6 calendar months · UTC</span></div>
                <p className="mt-2 text-sm text-muted-foreground">Creation dates of websites currently shown in this scope.</p>
                {months.some(m => m.count > 0) ? <RegistrationChart months={months}/> : <Empty icon={BarChart3} title="No registrations in this period" description="Registered websites with creation dates in this period will appear here."/>}
            </section>
            <section className={`${panel} min-w-0 p-5 sm:p-6`}>
                <h2 className="font-semibold">Recently registered</h2>
                {sites.length ? <ul className="mt-3 divide-y divide-border">
                    {[...sites].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 4).map(site => <li key={site.id} className="flex min-w-0 items-center gap-3 py-3">
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Globe2 size={16} aria-hidden="true"/></span>
                        <div className="min-w-0"><p className="truncate text-sm font-medium">{site.name}</p><p className="truncate text-xs text-muted-foreground">{site.url}</p></div>
                    </li>)}
                </ul> : <Empty icon={Globe2} title="No registered websites" description="Register a website to see it here."/>}
            </section>
        </div>
    </>;
}
