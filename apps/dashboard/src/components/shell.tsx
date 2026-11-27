'use client';
import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { LayoutDashboard, Building2, Globe2, Bot, Settings, Layers3, Menu, X, SunMoon, LogOut } from 'lucide-react';
import { Button } from './ui/button';
import { browserClient } from '@/lib/supabase/browser';
const links = [['/dashboard', 'Overview', LayoutDashboard], ['/organizations', 'Organizations', Building2], ['/websites', 'Websites', Globe2], ['/chatbots', 'Chatbots', Bot], ['/settings', 'Settings', Settings]] as const;
export function Shell({ children, email }: {
    children: React.ReactNode;
    email: string;
}) {
    const [open, setOpen] = useState(false);
    const [error, setError] = useState('');
    const path = usePathname();
    const router = useRouter();
    const { resolvedTheme, setTheme } = useTheme();
    async function logout() {
        const { error } = await browserClient().auth.signOut();
        if (error) {
            setError('Unable to sign out. Try again.');
            return;
        }
        router.replace('/login');
        router.refresh();
    }
    return <div className='min-h-screen'><a href='#main' className='sr-only focus:not-sr-only'>Skip to content</a>{open && <button aria-label='Close navigation overlay' onClick={() => setOpen(false)} className='fixed inset-0 bg-black/40 z-30 lg:hidden'/>}<aside className={`${open ? 'translate-x-0' : '-translate-x-full'} fixed inset-y-0 left-0 z-40 w-64 bg-card border-r border-border p-6 flex flex-col transition-transform lg:translate-x-0`}><Link href='/dashboard' className='flex gap-3 items-center text-xl font-bold'><span className='bg-primary text-white rounded-xl p-2'><Layers3 size={23}/></span>Blue Lines AI</Link><Button variant='ghost' className='lg:hidden mt-4' onClick={() => setOpen(false)}><X size={18}/> Close</Button><p className='text-xs font-semibold tracking-widest text-muted-foreground mt-12 mb-4'>WORKSPACE</p><nav className='space-y-2'>{links.map(([url, label, Icon]) => <Link key={url} href={url} onClick={() => setOpen(false)} aria-current={path === url ? 'page' : undefined} className={`flex items-center gap-3 px-3 py-3 rounded-lg text-sm font-medium ${path === url ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted'}`}><Icon size={19}/>{label}</Link>)}</nav><div className='mt-auto rounded-xl bg-muted p-4'><p className='font-semibold text-sm'>A foundation for what’s next</p><p className='text-sm text-muted-foreground mt-2'>Connect your workspace now. AI deployment arrives in a future phase.</p></div><p className='text-xs text-muted-foreground mt-5'>A product by Blue Lines Tech</p></aside><div className='lg:ml-64'><header className='h-20 px-5 md:px-10 border-b border-border bg-card flex items-center gap-3'><Button variant='ghost' className='lg:hidden' aria-label='Open navigation' aria-expanded={open} onClick={() => setOpen(true)}><Menu /></Button><span className='text-sm text-muted-foreground hidden sm:inline'>Workspace / <span className='text-foreground'>{links.find(l => l[0] === path)?.[1]}</span></span><div className='ml-auto flex items-center gap-2'><span className='text-sm truncate max-w-40 hidden md:block'>{email}</span><Button variant='ghost' aria-label='Toggle color theme' onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}><SunMoon size={18}/></Button><Button variant='ghost' onClick={logout} aria-label='Sign out'><LogOut size={18}/></Button></div></header>{error && <p role='alert' className='p-4 text-red-600'>{error}</p>}<main id='main' className='p-5 md:p-10 max-w-7xl mx-auto'>{children}</main></div></div>;
}
