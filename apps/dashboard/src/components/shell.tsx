'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { Bell, Building2, ChevronDown, ChevronRight, Globe2, Layers3, LogOut, Menu, PanelLeftClose, PanelLeftOpen, SunMoon, X } from 'lucide-react';
import { Button } from './ui/button';
import { browserClient } from '@/lib/supabase/browser';
import { navigation } from './navigation';
import { useWorkspace, WorkspaceProvider } from './workspace-context';

function Switchers() {
    const w = useWorkspace();
    return <div className="grid gap-2 sm:flex">
        <label className="scope-select">
            <Building2 size={16} aria-hidden="true"/>
            <span className="sr-only">Active organization</span>
            <select value={w.organizationId} disabled={!w.organizations.length || w.organizationLoading} onChange={e => w.chooseOrganization(e.target.value)}>
                {!w.organizations.length && <option value="">{w.organizationLoading ? 'Loading organizations…' : 'No organizations'}</option>}
                {w.organizations.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <ChevronDown size={14} aria-hidden="true"/>
        </label>
        <label className="scope-select">
            <Globe2 size={16} aria-hidden="true"/>
            <span className="sr-only">Active website</span>
            <select value={w.website?.id ?? ''} disabled={!w.websites.length || w.websiteLoading} onChange={e => w.chooseWebsite(e.target.value)}>
                <option value="">{w.websiteLoading ? 'Loading websites…' : w.websiteError ? 'Websites unavailable' : 'All websites'}</option>
                {w.websites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <ChevronDown size={14} aria-hidden="true"/>
        </label>
    </div>;
}

function Sidebar({ collapsed, close }: { collapsed?: boolean; close?: () => void }) {
    const path = usePathname();
    return <div className="flex min-h-full flex-col gap-8 px-4 py-6">
        <div className="flex items-center justify-between gap-2">
            <Link href="/dashboard" onClick={close} className="flex items-center gap-3 rounded-lg" aria-label="Blue Lines AI overview">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#3267f1] text-white"><Layers3 size={20}/></span>
                {!collapsed && <span className="text-base font-semibold tracking-tight text-white">Blue Lines AI</span>}
            </Link>
            {close && <Button variant="ghost" onClick={close} aria-label="Close navigation"><X size={18}/></Button>}
        </div>
        <nav aria-label="Main navigation" className="space-y-1">
            {!collapsed && <p className="px-2 pb-2 text-xs font-semibold tracking-wide text-slate-400">Workspace</p>}
            {navigation.map(({ href, label, icon: Icon }) => {
                const current = path === href;
                return <Link key={href} href={href} onClick={close} title={collapsed ? label : undefined} aria-label={collapsed ? label : undefined} aria-current={current ? 'page' : undefined}
                    className={`flex min-h-10 items-center gap-3 rounded-lg px-2.5 text-sm font-medium ${current ? 'bg-[#233d71] text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'}`}>
                    <Icon size={18} className="shrink-0" aria-hidden="true"/>{!collapsed && label}
                </Link>;
            })}
        </nav>
        {!collapsed && <p className="mt-auto border-t border-white/10 px-2 pt-4 text-xs text-slate-400">Blue Lines Tech</p>}
    </div>;
}

function UtilityMenu({ label, trigger, children }: { label: string; trigger: React.ReactNode; children: React.ReactNode }) {
    const ref = useRef<HTMLDetailsElement>(null);
    return <details ref={ref} className="relative" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={event => {
        if (event.key === 'Escape' && ref.current?.open) {
            ref.current.open = false;
            ref.current.querySelector('summary')?.focus();
        }
    }}>
        <summary aria-label={label} className="grid size-10 cursor-pointer list-none place-items-center rounded-lg hover:bg-muted [&::-webkit-details-marker]:hidden">{trigger}</summary>
        <div className="absolute right-0 top-full z-20 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-card p-3 shadow-xl">{children}</div>
    </details>;
}

function WorkspaceShell({ children, email }: { children: React.ReactNode; email: string }) {
    const [collapsed, setCollapsed] = useState(false);
    const [error, setError] = useState('');
    const [signingOut, setSigningOut] = useState(false);
    const mobile = useRef<HTMLDialogElement>(null);
    const path = usePathname();
    const router = useRouter();
    const { resolvedTheme, setTheme } = useTheme();
    const label = navigation.find(entry => entry.href === path)?.label;
    async function logout() {
        setSigningOut(true);
        setError('');
        try {
            const { error } = await browserClient().auth.signOut();
            if (error) throw error;
            router.replace('/login');
            router.refresh();
        } catch {
            setError('Unable to sign out. Try again.');
        } finally {
            setSigningOut(false);
        }
    }
    return <div className="min-h-screen">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:bg-card focus:p-3">Skip to content</a>
        <aside className={`fixed inset-y-0 left-0 hidden overflow-y-auto bg-[#111e38] lg:block ${collapsed ? 'w-[72px]' : 'w-[232px]'}`}><Sidebar collapsed={collapsed}/></aside>
        <dialog ref={mobile} aria-label="Workspace navigation" className="m-0 h-dvh max-h-dvh w-64 max-w-full bg-[#111e38] text-slate-200 backdrop:bg-black/50">
            <Sidebar close={() => mobile.current?.close()}/>
        </dialog>
        <div className={collapsed ? 'lg:ml-[72px]' : 'lg:ml-[232px]'}>
            <header className="border-b border-border bg-card">
                <div className="mx-auto flex max-w-[1480px] items-center gap-2 px-4 py-2.5 sm:px-7">
                    <Button variant="ghost" className="px-2 lg:hidden" aria-label="Open navigation" onClick={() => mobile.current?.showModal()}><Menu size={20}/></Button>
                    <Button variant="ghost" className="hidden px-2 lg:inline-flex" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setCollapsed(value => !value)}>{collapsed ? <PanelLeftOpen size={19}/> : <PanelLeftClose size={19}/>}</Button>
                    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
                        <Link href="/dashboard" className="hidden text-muted-foreground hover:text-foreground sm:inline">Workspace</Link>
                        <ChevronRight size={14} className="hidden text-muted-foreground sm:block" aria-hidden="true"/>
                        <span aria-current="page" className="truncate font-medium">{label}</span>
                    </nav>
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                        <Button variant="ghost" className="px-2" aria-label="Toggle color theme" onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}><SunMoon size={19}/></Button>
                        <UtilityMenu label="Notifications" trigger={<Bell size={19}/>}>
                            <p className="font-semibold">Notifications</p>
                            <p className="mt-2 text-sm text-muted-foreground">Workspace notifications are not configured.</p>
                        </UtilityMenu>
                        <UtilityMenu label="User profile" trigger={<span className="grid size-8 place-items-center rounded-full bg-primary/15 text-sm font-bold text-primary">{email.slice(0, 1).toUpperCase()}</span>}>
                            <p className="break-all px-2 py-1 text-sm font-medium">{email}</p>
                            <Button asChild variant="ghost" className="w-full justify-start"><Link href="/settings">Account settings</Link></Button>
                            <Button variant="ghost" className="w-full justify-start" disabled={signingOut} onClick={logout}><LogOut size={16}/>{signingOut ? 'Signing out…' : 'Sign out'}</Button>
                            {error && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{error}</p>}
                        </UtilityMenu>
                    </div>
                </div>
                <div className="mx-auto max-w-[1480px] px-4 pb-3 sm:px-7"><Switchers/></div>
            </header>
            <main id="main" tabIndex={-1} className="mx-auto max-w-[1480px] px-4 py-7 sm:px-7 lg:py-9">{children}</main>
        </div>
    </div>;
}

export function Shell(props: { children: React.ReactNode; email: string }) {
    return <WorkspaceProvider><WorkspaceShell {...props}/></WorkspaceProvider>;
}
