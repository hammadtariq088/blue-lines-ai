import { serverClient } from '@/lib/supabase/server';
import { WorkspaceSettings } from '@/components/workspace-settings';

export default async function Page() {
    const db = await serverClient();
    const { data: { user } } = await db.auth.getUser();
    return <WorkspaceSettings email={user?.email ?? 'Account'}/>;
}
