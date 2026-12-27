'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ResponsiveContainer, CartesianGrid, XAxis, YAxis, Tooltip, Bar, BarChart, LineChart, Line } from 'recharts';
import { leadStages } from '@blue-lines/shared';
import { LoadError, PageHeading, panel } from './dashboard-ui';
import { botOptions, caption, display, inputStyle, query, quiet, Select, StaffScope, type SocketScope, useStaffData } from './support-common';
import { utcRange } from '@/lib/analytics-dates';
import { useWorkspace } from './workspace-context';
import { Button } from './ui/button';

type ChartRow = Record<string, string | number | null>;
type Business = {
    totals: Record<string, number | null>;
    latency: { samples: number; average: number | null; p50: number | null; p95: number | null };
    daily: ChartRow[]; websites: ChartRow[]; chatbots: ChartRow[]; pipeline: Record<string, number>;
};
type Usage = { total: TokenRow; daily: TokenRow[]; monthly: TokenRow[]; websites: TokenRow[]; chatbots: TokenRow[];
    quota: (TokenRow & { id: string; name: string; published_budget: number | null; published_remaining: number | null;
        knowledge: { remaining: number; budget: number }; catalog: { remaining: number; budget: number };
        monthly_spend: number; private_monthly_usd: number | null; published_monthly_usd: number | null;
        private_budget: number | null; private_remaining: number | null })[] };
type TokenRow = { day?: string; month?: string; name?: string; website_name?: string; input: number; output: number; embeddings: number;
    chat_tokens: number; knowledge_tokens: number; catalog_tokens: number; legacy_tokens: number;
    chat_usd: number; knowledge_usd: number; catalog_usd: number;
    conservative: number; pending: number; unsplit: number; accounted: number; estimated_usd: number | null };
const metrics = [
    ['conversations', 'Conversations'], ['visitors', 'Unique visitor sessions'], ['messages', 'Messages'],
    ['ai', 'AI responses'], ['human', 'Human responses'], ['active', 'Active conversations'],
    ['resolved', 'Resolved conversations'], ['leads', 'Generated leads'], ['qualified', 'Qualified leads'],
    ['converted', 'Converted leads'], ['capture_rate', 'Lead capture rate'], ['conversion_rate', 'Lead conversion rate'],
    ['fallback_rate', 'Knowledge fallback rate'], ['handover_rate', 'Human handover rate'],
] as const;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });

export function BusinessAnalytics() {
    return <>
        <PageHeading title="Analytics" description="Track customer conversations, lead outcomes, and AI usage in the selected workspace."/>
        <StaffScope>{scope => <AnalyticsView key={scope.base + '/' + scope.website} {...scope}/>}</StaffScope>
    </>;
}
function AnalyticsView({ base, website, config }: SocketScope) {
    const { organizationId } = useWorkspace();
    const [tab, setTab] = useState('business');
    const [bot, setBot] = useState('');
    const usageBot = useSearchParams().get('usage');
    useEffect(() => {
        if (usageBot && config.canManage && botOptions(config, website).some(value => value.id === usageBot)) {
            setTab('usage');
            setBot(usageBot);
        }
    }, [usageBot, config, website]);
    const [preset, setPreset] = useState('30');
    const [range, setRange] = useState(() => utcRange(30));
    const valid = Boolean(range.from && range.to && range.from <= range.to &&
        (Date.parse(range.to) - Date.parse(range.from)) / 86400000 <= 365);
    const suffix = query({ website, bot, ...range });
    const business = useStaffData<Business>(valid && tab === 'business' ? base + '/analytics' + suffix : '');
    const usage = useStaffData<Usage>(valid && tab === 'usage' && config.canManage ? base + '/usage' + suffix : '');
    const shopping = useStaffData<Record<string, number | null>>(valid && tab === 'business' && config.canManage && organizationId
        ? '/organizations/' + organizationId + '/woocommerce-analytics' + suffix : '');
    const current = tab === 'usage' ? usage : business;
    return <div className="space-y-5">
        {config.canManage && <div role="group" aria-label="Analytics view" className="flex flex-wrap gap-2">
            <Button type="button" aria-pressed={tab === 'business'} variant={tab === 'business' ? 'default' : 'outline'} onClick={() => setTab('business')}>Business performance</Button>
            <Button type="button" aria-pressed={tab === 'usage'} variant={tab === 'usage' ? 'default' : 'outline'} onClick={() => setTab('usage')}>AI usage and cost</Button>
        </div>}
        <section className={panel + ' grid grid-cols-2 gap-3 p-4 md:grid-cols-4'} aria-label="Analytics filters">
            <Select label="Chatbot" value={bot} options={botOptions(config, website)} placeholder="All chatbots" change={setBot}/>
            <Select label="Date range (UTC)" value={preset} options={[{ id: '1', name: 'Today' }, { id: '7', name: 'Last 7 days' },
                { id: '30', name: 'Last 30 days' }, { id: '90', name: 'Last 90 days' }, { id: 'custom', name: 'Custom range' }]}
                change={value => { setPreset(value); if (value !== 'custom') setRange(utcRange(Number(value))); }}/>
            <label className="space-y-1"><span className={caption}>From</span><input type="date" className={inputStyle} disabled={preset !== 'custom'} value={range.from}
                onChange={e => setRange({ ...range, from: e.target.value })}/></label>
            <label className="space-y-1"><span className={caption}>Through</span><input type="date" className={inputStyle} disabled={preset !== 'custom'} value={range.to}
                onChange={e => setRange({ ...range, to: e.target.value })}/></label>
        </section>
        {!valid && <p role="alert" className={quiet}>Choose an ordered date range of 366 days or fewer.</p>}
        {current.error && <LoadError message={current.error} retry={current.refresh}/>}
        {valid && !current.data && !current.error && <p role="status" className={quiet}>Loading metrics…</p>}
        {business.data && tab === 'business' && <BusinessView data={business.data}/>}
        {shopping.data && tab === 'business' && <section className="space-y-3">
            <h2 className="text-lg font-semibold">WooCommerce shopping activity</h2>
            <p className={quiet}>Opted-in chats only. Cart additions are reported after WooCommerce confirms the browser request. Checkout clicks count link interactions.</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {Object.entries({
                    conversations: 'Shopping conversations', searches: 'Product searches', recommendations: 'Recommendation replies shown',
                    impressions: 'Product cards rendered', clicks: 'Product card clicks', cartAdditions: 'Cart additions',
                    checkoutClicks: 'Checkout link clicks', leads: 'Shopping leads', verifiedOrders: 'Verified orders', verifiedRevenue: 'Verified revenue',
                }).map(([key, label]) => <Metric key={key} label={label}
                    value={shopping.data?.[key] == null ? 'Unavailable' : number.format(shopping.data[key])}/>)}
            </div>
        </section>}
        {usage.data && tab === 'usage' && <UsageView data={usage.data}/>}
    </div>;
}
function Metric({ label, value }: { label: string; value: string }) {
    return <article className={panel + ' p-4'}><p className={caption}>{label}</p><p className="mt-2 text-xl font-semibold tracking-tight">{value}</p></article>;
}
function BusinessView({ data }: { data: Business }) {
    const t = data.totals;
    return <>
        <p className={quiet}>Customer activity only. Dates and chart buckets use UTC. Status and pipeline figures reflect current states.</p>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {metrics.map(([id, label]) => <Metric key={id} label={label} value={t[id] == null ? 'Unavailable' : (id.endsWith('_rate') ? percent : number).format(t[id])}/>)}
            {([['average', 'Average first response'], ['p50', 'Median first response'], ['p95', '95th percentile first response']] as const)
                .map(([key, label]) => <Metric key={key} label={label} value={data.latency[key] == null ? 'Unavailable' : number.format(data.latency[key]) + ' s'}/>)}
        </div>
        <p className={caption}>Response latency samples: {number.format(data.latency.samples)}</p>
        <div className="grid gap-4 lg:grid-cols-2">
            <Chart title="Conversation activity" data={data.daily} category="day" value="conversations"/>
            <Chart title="Messages" data={data.daily} category="day" value="messages"/>
            <Chart title="Lead generation" data={data.daily} category="day" value="leads"/>
            <Chart title="Lead pipeline" data={leadStages.map(stage => ({ name: display(stage), count: data.pipeline[stage] ?? 0 }))} category="name" value="count" bars/>
            <Chart title="Conversations by website" data={data.websites.slice(0, 15)} category="name" value="count" bars/>
            <Chart title="Conversations by chatbot" data={data.chatbots.slice(0, 15)} category="name" value="count" bars/>
            <Chart title="Resolved conversations by chatbot" data={data.chatbots.slice(0, 15)} category="name" value="resolved" bars/>
            <Chart title="Conversation handling" data={[{ name: 'AI', count: t.ai_handling }, { name: 'Human', count: t.human_handling },
                { name: 'Waiting', count: t.waiting }]} category="name" value="count" bars/>
            <Chart title="Knowledge fallbacks" data={data.daily} category="day" value="fallbacks"/>
            <Chart title="Average first response (seconds)" data={data.daily} category="day" value="seconds"/>
        </div>
    </>;
}
function Chart({ title, data, category, value, bars }: { title: string; data: ChartRow[]; category: string; value: string; bars?: boolean }) {
    const Component = bars ? BarChart : LineChart;
    return <section className={panel + ' min-w-0 p-4'}>
        <h2 className="mb-3 font-semibold">{title}</h2>
        {data.some(row => typeof row[value] === 'number' && (row[value] !== 0 || value === 'seconds')) ? <>
            <div className="h-64 min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                    <Component data={data} margin={{ left: -12, right: 12, top: 10, bottom: 5 }}>
                        <CartesianGrid strokeOpacity={0.16} vertical={false}/>
                        <XAxis dataKey={category} tick={{ fontSize: 11 }} minTickGap={22} tickFormatter={label => category === 'day' ? label.slice(5) : label}/>
                        <YAxis tick={{ fontSize: 11 }} allowDecimals={value === 'seconds'}/>
                        <Tooltip contentStyle={{ background: 'var(--card)', color: 'var(--foreground)' }}/>
                        {bars ? <Bar dataKey={value} fill="var(--primary)" radius={[4, 4, 0, 0]}/>
                            : <Line type="monotone" dataKey={value} stroke="var(--primary)" strokeWidth={2} dot={data.length < 12} connectNulls={false}/>}
                    </Component>
                </ResponsiveContainer>
            </div>
            <details className="mt-2 text-sm"><summary className="cursor-pointer">View chart data</summary>
                <dl className="mt-2 max-h-56 divide-y divide-border overflow-auto">{data.map((row, index) => <div key={index} className="flex gap-3 py-1">
                    <dt className="flex-1">{row[category]}</dt><dd>{typeof row[value] === 'number' ? number.format(row[value]) : 'Unavailable'}</dd></div>)}</dl>
            </details>
        </> : <p className={quiet + ' py-6'}>{data.some(row => row[value] === 0) ? 'No activity in this period.' : 'No measurements available.'}</p>}
    </section>;
}
const usageColumns = [
    ['chat_tokens', 'Chat and retrieval'], ['knowledge_tokens', 'Knowledge indexing'], ['catalog_tokens', 'Catalog embeddings'],
    ['legacy_tokens', 'Unclassified embeddings'], ['chat_usd', 'Chat USD'], ['knowledge_usd', 'Indexing USD'], ['catalog_usd', 'Catalog USD'],
    ['input', 'Verified input'], ['output', 'Verified output'], ['embeddings', 'Verified embeddings'], ['unsplit', 'Verified without split'],
    ['conservative', 'Conservative'], ['pending', 'Pending'], ['accounted', 'Accounted'], ['estimated_usd', 'Estimated USD'],
] as const;
function UsageView({ data }: { data: Usage }) {
    return <>
        <p className={quiet}>Usage includes authorized workspace activity from the shared ledger. Estimated USD uses the configured model rates recorded at settlement.</p>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{usageColumns.map(([key, label]) =>
            <Metric key={key} label={label} value={usageValue(data.total[key], key)}/>)}</div>
        <UsageTable title="Daily usage" rows={data.daily} label={row => row.day ?? ''}/>
        <UsageTable title="Monthly usage" rows={data.monthly} label={row => row.month ?? ''}/>
        <UsageTable title="Website usage" rows={data.websites} label={row => row.website_name ?? ''}/>
        <UsageTable title="Chatbot usage" rows={data.chatbots} label={row => row.name ?? ''}/>
        <section className={panel + ' space-y-3 p-4'}>
            <h2 className="font-semibold">Chatbot limits (UTC)</h2>
            {data.quota.length ? <ul className="divide-y divide-border text-sm">{data.quota.map(row => <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="font-medium">{row.name}</span><span>Published {quotaValue(row.published_remaining, row.published_budget)} · Private {quotaValue(row.private_remaining, row.private_budget)}
                    {' · '}{number.format(row.pending)} pending chat tokens</span>
                <span>Knowledge {quotaValue(row.knowledge.remaining, row.knowledge.budget)}
                    {' · '}Catalog {quotaValue(row.catalog.remaining, row.catalog.budget)}</span>
                <span>Monthly {usd.format(row.monthly_spend)} accounted
                    {' · '}Private limit {usageValue(row.private_monthly_usd, 'estimated_usd')}
                    {' · '}Published limit {usageValue(row.published_monthly_usd, 'estimated_usd')}</span>
            </li>)}</ul> : <p className={quiet}>No chatbot quota is configured in this scope.</p>}
        </section>
    </>;
}
function quotaValue(remaining: number | null, budget: number | null) {
    return remaining == null || budget == null ? 'unavailable' : number.format(remaining) + ' of ' + number.format(budget);
}
function usageValue(value: number | null, key: string) {
    return value == null ? 'Unavailable' : (key.endsWith('_usd') ? usd : number).format(value);
}
function UsageTable({ title, rows, label }: { title: string; rows: TokenRow[]; label: (row: TokenRow) => string }) {
    return <section className={panel + ' p-4'}><h2 className="mb-3 font-semibold">{title}</h2>
        {rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[780px] text-sm">
            <thead className="bg-muted/50 text-left"><tr><th scope="col" className="p-2">Scope</th>{usageColumns.map(([key, heading]) =>
                <th scope="col" key={key} className="p-2 font-medium">{heading}</th>)}</tr></thead>
            <tbody className="divide-y divide-border">{rows.map((row, index) => <tr key={index}><th scope="row" className="p-2 text-start">{label(row)}</th>
                {usageColumns.map(([key]) => <td key={key} className="p-2">{usageValue(row[key], key)}</td>)}</tr>)}</tbody>
        </table></div> : <p className={quiet}>No ledger entries in this period.</p>}
    </section>;
}
