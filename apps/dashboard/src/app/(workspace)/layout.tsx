import { redirect } from 'next/navigation';
import { serverClient } from '@/lib/supabase/server';
import { isConfigured } from '@/lib/env';
import { Shell } from '@/components/shell';
export const dynamic = 'force-dynamic';
export default async function Layout({ children }: {
    children: React.ReactNode;
}) {
    if (!isConfigured())
        redirect('/login');
    const db = await serverClient();
    const { data: { user } } = await db.auth.getUser();
    if (!user)
        redirect('/login');
    return <Shell email={user.email ?? 'Account'}>{children}</Shell>;
}
