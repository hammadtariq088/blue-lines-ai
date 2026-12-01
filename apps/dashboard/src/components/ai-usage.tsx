'use client';

import { useEffect, useState } from 'react';
import { type AiQuotaSnapshot } from '@blue-lines/shared';
import { api } from '@/lib/api';
import { LoadError, Skeleton, panel } from './dashboard-ui';
import { Button } from './ui/button';

function Balance({ label, balance }: { label: string; balance: AiQuotaSnapshot['chatbot'] }) {
    const cost = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
    const values: [string, string | number][] = [
        ['Daily token budget', balance.budget], ['Verified tokens consumed', balance.actual],
        ['Pending reserved tokens', balance.pending], ['Finalized accounted tokens', balance.finalized],
        ['Remaining tokens', balance.remaining], ['Estimated API cost', cost.format(balance.estimatedUsd)],
    ];
    return <div className="min-w-0 rounded-xl border border-border p-4">
        <h3 className="mb-3 text-sm font-semibold">{label}</h3>
        <dl className="space-y-2 text-sm">
            {values.map(([name, value]) => <div className="flex justify-between gap-3" key={name}>
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="text-right font-medium tabular-nums">{value.toLocaleString()}</dd>
            </div>)}
        </dl>
    </div>;
}

export function AiUsage({ path, revision }: { path: string; revision: number }) {
    const [refresh, setRefresh] = useState(0);
    const [result, setResult] = useState<{ data: AiQuotaSnapshot } | { error: string }>();
    useEffect(() => {
        const controller = new AbortController();
        void api<AiQuotaSnapshot>(path, { signal: controller.signal })
            .then(data => { if (!controller.signal.aborted) setResult({ data }); })
            .catch(error => { if (!controller.signal.aborted) setResult({ error: error.message }); });
        return () => controller.abort();
    }, [path, refresh, revision]);
    const reload = () => setRefresh(value => value + 1);
    const data = result && 'data' in result ? result.data : undefined;
    return <section className={`${panel} mt-4 p-5`} aria-labelledby="private-ai-usage">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 id="private-ai-usage" className="font-semibold">AI Usage and Limits</h2>
            <Button type="button" variant="outline" onClick={reload}>Refresh usage</Button>
        </div>
        {!result && <Skeleton label="Loading AI usage"/>}
        {result && 'error' in result && <LoadError message={result.error} retry={reload}/>}
        {data && <>
            <div className="grid gap-4 md:grid-cols-2">
                <Balance label="Selected chatbot" balance={data.chatbot}/>
                {data.project ? <Balance label="Project" balance={data.project}/> :
                    <div className="rounded-xl border border-border p-4 text-sm">
                        <h3 className="mb-3 font-semibold">Project</h3>
                        <p className="text-muted-foreground">Daily token budget <strong className="text-foreground">{data.projectBudget.toLocaleString()}</strong></p>
                        <p className="mt-2 text-muted-foreground">Project-wide usage and remaining tokens are visible to platform administrators.</p>
                    </div>}
            </div>
            <p className="mt-3 text-sm text-muted-foreground">Next UTC reset <time dateTime={data.resetAt}>{new Date(data.resetAt).toUTCString()}</time></p>
            <p className="mt-1 text-xs text-muted-foreground">Verified usage and cost reflect settled provider reports. Unknown usage remains charged at its reservation.</p>
        </>}
    </section>;
}
