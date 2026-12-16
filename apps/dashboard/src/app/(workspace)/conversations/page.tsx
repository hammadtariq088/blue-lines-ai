import { Suspense } from 'react';
import { ConversationsInbox } from '@/components/conversations-inbox';

export default function Page() {
    return <Suspense fallback={<p role="status">Loading workspace…</p>}><ConversationsInbox/></Suspense>;
}
