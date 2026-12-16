import { Suspense } from 'react';
import { LeadCrm } from '@/components/lead-crm';

export default function Page() {
    return <Suspense fallback={<p role="status">Loading workspace…</p>}><LeadCrm/></Suspense>;
}
