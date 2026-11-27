'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Layers3 } from 'lucide-react';
import { browserClient } from '@/lib/supabase/browser';
import { authErrorMessage } from '@/lib/supabase/fetch';
import { isConfigured } from '@/lib/env';
import { Button } from './ui/button';
import { Input } from './ui/input';
export function AuthForm({ register = false }: {
    register?: boolean;
}) {
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const router = useRouter();
    const configured = isConfigured();
    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setBusy(true);
        setError('');
        setMessage('');
        const data = new FormData(event.currentTarget);
        const email = String(data.get('email')).trim();
        const password = String(data.get('password'));
        try {
            const db = browserClient();
            const result = register ? await db.auth.signUp({ email, password, options: { emailRedirectTo: `${window.location.origin}/auth/callback` } }) : await db.auth.signInWithPassword({ email, password });
            if (result.error)
                throw result.error;
            if (register && !result.data.session) {
                setMessage('Check your email to confirm your account, then sign in.');
            }
            else {
                router.replace('/dashboard');
                router.refresh();
            }
        }
        catch (e) {
            setError(authErrorMessage(e));
        }
        finally {
            setBusy(false);
        }
    }
    return <main className='min-h-screen grid lg:grid-cols-2'><section className='hidden lg:flex flex-col justify-between bg-[#12367e] text-white p-16'><Link href='/' className='flex items-center gap-3 text-xl font-bold'><Layers3 /> Blue Lines AI</Link><div><p className='text-blue-200 mb-5 tracking-widest text-sm'>ONE WORKSPACE. EVERY BUSINESS.</p><h1 className='text-5xl font-semibold leading-tight max-w-lg'>Better conversations.<br />Built together.</h1><p className='mt-7 text-blue-100 text-lg max-w-md'>A central home for your organizations, websites, and the customer experiences you’ll create.</p><div className='mt-12 grid grid-cols-3 gap-3'>{['Organize', 'Customize', 'Connect'].map(t => <div className='border-t border-blue-400/50 pt-4' key={t}>{t}</div>)}</div></div><p className='text-blue-200 text-sm'>Blue Lines Tech · Business intelligence, thoughtfully built.</p></section><section className='flex items-center justify-center p-6'><div className='w-full max-w-md'><p className='text-primary font-bold mb-10 lg:hidden'>Blue Lines AI</p><p className='text-sm text-primary font-semibold mb-3'>YOUR CONNECTED WORKSPACE</p><h2 className='text-3xl font-bold'>{register ? 'Create your account' : 'Welcome back'}</h2><p className='text-muted-foreground mt-3 mb-8'>{register ? 'Start with your account. Add your organization next.' : 'Sign in to manage your organizations and websites.'}</p>{!configured && <p role='status' className='rounded-lg border border-border bg-muted p-4 mb-6'>Setup required: configure the dashboard’s public Supabase variables and API URL. See README.md.</p>}<form onSubmit={submit} className='space-y-5'><label className='block text-sm font-medium'>Work email<Input name='email' type='email' autoComplete='email' required className='mt-2'/></label><label className='block text-sm font-medium'>Password<Input name='password' type='password' minLength={register ? 12 : 1} maxLength={128} autoComplete={register ? 'new-password' : 'current-password'} required className='mt-2'/></label>{register && <p className='text-sm text-muted-foreground'>Use at least 12 characters.</p>}{error && <p role='alert' className='text-red-600'>{error}</p>}{message && <p role='status'>{message}</p>}<Button className='w-full' disabled={busy || !configured}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</Button></form><p className='mt-7 text-sm text-muted-foreground'>{register ? 'Already have an account?' : 'New to Blue Lines AI?'} <Link className='text-primary font-semibold' href={register ? '/login' : '/register'}>{register ? 'Sign in' : 'Create an account'}</Link></p></div></section></main>;
}
