import { Suspense } from 'react';
import { BusinessAnalytics } from '@/components/business-analytics';

export default function Page() {
    return <Suspense fallback={<p role="status">Loading workspace…</p>}><BusinessAnalytics/></Suspense>;
}
