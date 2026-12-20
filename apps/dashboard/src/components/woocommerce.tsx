'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { wooConnect, wooSearch, wooSettings, type WooSettings } from '@blue-lines/shared';
import { api } from '@/lib/api';
import { publicEnv } from '@/lib/env';
import { LoadError, PageHeading, panel, Skeleton } from './dashboard-ui';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useWorkspace } from './workspace-context';

type Store = {
    id: string; name: string; origin: string; currency: string; settings: WooSettings; checkedAt: string;
    syncedAt: string | null; lastWebhookAt: string | null; webhookConfigured: boolean;
    job: { state: string; page: number; pages: number | null; error: string | null; dueAt: string | null };
    counts: { products: number; categories: number; variations: number; outOfStock: number };
};
type CatalogRow = {
    product: { id: number; title: string; sku: string; image?: string; currency: string; price: string | null;
        categories: string[]; stock: string; description: string; type: string; attributes: string[];
        variations: { id: number; sku: string; price: string; stock_status: string }[] };
    synced_at: string; rank: number;
};
const date = (value: string | null) => value ? new Date(value).toLocaleString() : 'None recorded';
const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });
const control = 'h-10 rounded-lg border border-border bg-background px-2';
const field = 'grid gap-1 text-sm font-medium';

function Catalog({ path, origin, syncedAt }: { path: string; origin: string; syncedAt: string | null }) {
    const [data, setData] = useState<CatalogRow[]>([]);
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(1);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    useEffect(() => {
        const controller = new AbortController();
        const params = new URLSearchParams(query);
        params.set('page', String(page));
        api<CatalogRow[]>(path + '/catalog?' + params, { signal: controller.signal }).then(rows => {
            if (!controller.signal.aborted) { setData(rows); setError(''); setLoading(false); }
        }).catch(error => { if (!controller.signal.aborted) { setError(error.message); setLoading(false); } });
        return () => controller.abort();
    }, [path, query, page, syncedAt]);
    function search(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const values: Record<string, string> = {};
        new FormData(event.currentTarget).forEach((value, name) => { if (typeof value === 'string' && value) values[name] = value; });
        if (!wooSearch.safeParse(values).success) { setError('Check search filters and enter prices as decimal amounts.'); return; }
        const next = new URLSearchParams(values as Record<string, string>).toString();
        if (next !== query || page !== 1) setLoading(true);
        setPage(1);
        setQuery(next);
        setError('');
    }
    return <section className={panel + ' space-y-4 p-5'}>
        <h2 className="text-lg font-semibold">Public catalog</h2>
        <form onSubmit={search} className="grid items-end gap-2 sm:grid-cols-3 lg:grid-cols-5">
            <label className={field}>Name or SKU<Input name="q" maxLength={160}/></label>
            <label className={field}>Category<Input name="category" maxLength={100}/></label>
            <label className={field}>Maximum price<Input name="maxPrice" inputMode="decimal" maxLength={24}/></label>
            <label className={field}>Stock<select name="stock" className={control}><option value="">Any</option><option value="instock">In stock</option>
                <option value="outofstock">Out of stock</option><option value="onbackorder">Backorder</option></select></label>
            <Button>Search catalog</Button>
        </form>
        {error && <LoadError message={error}/>}
        {loading ? <p role="status">Loading catalog</p> : !data.length ? <p>No synchronized products match these filters.</p> :
            <div className="overflow-x-auto"><table className="w-full min-w-[44rem] text-left text-sm">
                <thead><tr className="border-b border-border"><th className="py-2">Product</th><th>SKU</th><th>Category</th>
                    <th>Price</th><th>Stock</th><th>Last sync</th></tr></thead>
                <tbody>{data.slice(0, 25).map(({ product: p, synced_at, rank }) => <tr key={p.id} className="border-b border-border align-top">
                    <td className="max-w-72 py-3 pr-4"><details>
                        <summary className="cursor-pointer font-medium">{p.image?.startsWith(origin + '/') &&
                            <img className="mr-2 inline size-9 rounded object-contain" src={p.image} alt="" loading="lazy" referrerPolicy="no-referrer"/>}
                            {p.title}</summary>
                        <p className="my-2">{p.type} · Public · Search score {rank.toFixed(2)}</p>
                        <p>{p.description || 'No published description'}</p>
                        <p className="mt-2">{p.attributes.join(', ')}</p>
                        <ul className="mt-2 space-y-1">{p.variations.map(v => <li key={v.id}>{v.sku || v.id} · {v.price || 'Price unavailable'} · {v.stock_status}</li>)}</ul>
                    </details></td><td className="py-3 pr-4">{p.sku || '—'}</td><td className="py-3 pr-4">{p.categories.join(', ') || '—'}</td>
                    <td className="py-3 pr-4">{p.price ? p.currency + ' ' + p.price : '—'}</td>
                    <td className="py-3 pr-4">{({ instock: 'In stock', outofstock: 'Out of stock', onbackorder: 'Backorder' })[p.stock]}</td>
                    <td className="py-3">{date(synced_at)}</td>
                </tr>)}</tbody>
            </table></div>}
        <div className="flex items-center gap-3">
            <Button variant="outline" disabled={loading || page <= 1} onClick={() => { setLoading(true); setPage(page - 1); }}>Previous</Button>
            <span>Page {page}</span>
            <Button variant="outline" disabled={loading || data.length < 26 || page >= 500}
                onClick={() => { setLoading(true); setPage(page + 1); }}>Next</Button>
        </div>
    </section>;
}

function Settings({ store, bots, save }: { store: Store; bots: { id: string; name: string }[];
    save: (settings: WooSettings) => Promise<void> }) {
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const value = wooSettings.safeParse({
            intervalMinutes: Number(form.get('interval')), chatbotId: form.get('bot') || null,
            excludedIds: String(form.get('exclusions')).split(/[\s,]+/).filter(Boolean).map(Number),
            inStockOnly: form.has('stock'), cards: form.has('cards'), cart: form.has('cart'), orderTracking: form.has('orders'),
        });
        if (!value.success) { setError('Check the synchronization interval and enter up to 100 numeric product IDs.'); return; }
        setSaving(true);
        setError('');
        try { await save(value.data); } finally { setSaving(false); }
    }
    return <form onSubmit={submit} className={panel + ' grid gap-4 p-5'}>
        <h2 className="text-lg font-semibold">Shopping settings</h2>
        {error && <LoadError message={error}/>}
        <div className="grid gap-4 md:grid-cols-3">
            <label className={field}>Chatbot<select className={control} name="bot" defaultValue={store.settings.chatbotId ?? ''}>
                <option value="">Shopping disabled</option>
                {bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
                {store.settings.chatbotId && !bots.some(bot => bot.id === store.settings.chatbotId) &&
                    <option value={store.settings.chatbotId}>Current chatbot</option>}
            </select></label>
            <label className={field}>Sync frequency<select className={control} name="interval" defaultValue={store.settings.intervalMinutes}>
                <option value={0}>Manual</option><option value={60}>Hourly</option><option value={360}>Every six hours</option><option value={1440}>Daily</option>
            </select></label>
            <label className={field}>Excluded product IDs<Input name="exclusions" defaultValue={store.settings.excludedIds.join(', ')} maxLength={1800}/></label>
        </div>
        <div className="flex flex-wrap gap-4 text-sm">
            {([['stock','Only recommend available products','inStockOnly'], ['cards','Show product cards','cards'],
                ['cart','Enable cart actions','cart'], ['orders','Link to store account for orders','orderTracking']] as const).map(([name, label, key]) =>
                <label key={name}><input className="mr-2" name={name} type="checkbox" defaultChecked={store.settings[key]}/>{label}</label>)}
        </div>
        <div><Button disabled={saving}>Save shopping settings</Button></div>
    </form>;
}

function StoreManager({ base, origin }: { base: string; origin: string }) {
    const path = base + '/woocommerce';
    const [data, setData] = useState<{ store: Store | null; syncEnabled: boolean }>();
    const [bots, setBots] = useState<{ id: string; name: string }[]>([]);
    const [revision, setRevision] = useState(0);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const store = data?.store;
    const id = store?.id;
    const child = path + '/' + id;
    const running = store?.job.state === 'queued' || store?.job.state === 'running';
    useEffect(() => {
        const controller = new AbortController();
        api<NonNullable<typeof data>>(path, { signal: controller.signal }).then(value => {
            if (!controller.signal.aborted) setData(value);
        }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
        return () => controller.abort();
    }, [path, revision]);
    useEffect(() => {
        if (!id) return;
        const controller = new AbortController();
        api<{ bots: typeof bots }>(base + '/builder', { signal: controller.signal }).then(value => {
            if (!controller.signal.aborted) setBots(value.bots);
        }).catch(() => {});
        return () => controller.abort();
    }, [base, id]);
    useEffect(() => {
        if (!running) return;
        const timeout = setTimeout(() => setRevision(value => value + 1), 5000);
        return () => clearTimeout(timeout);
    }, [running, revision]);
    async function action(target: string, options: RequestInit, success: string, form?: HTMLFormElement) {
        setBusy(true); setError(''); setMessage('');
        try {
            const result = await api<{ hasPublicProducts?: boolean } | undefined>(target, options);
            form?.reset();
            setMessage(success + (result?.hasPublicProducts === false ? ' No eligible public product was found in the connection sample.' : ''));
            setRevision(value => value + 1);
        } catch (error) { setError((error as Error).message); }
        finally { setBusy(false); }
    }
    function connect(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const input = wooConnect.safeParse({ origin, name: form.get('name'), credentials: {
            consumerKey: form.get('key'), consumerSecret: form.get('secret'),
        } });
        if (!input.success) { setError('Use the registered public HTTPS origin and a valid WooCommerce read-only key pair.'); return; }
        void action(path, json('POST', input.data), 'WooCommerce connection verified.', event.currentTarget);
    }
    return <div className="space-y-5">
        {error && <LoadError message={error} retry={() => { setError(''); setRevision(value => value + 1); }}/>}
        {message && <p role="status">{message}</p>}
        {!data && !error && <Skeleton label="Loading WooCommerce"/>}
        {data && <section className={panel + ' space-y-4 p-5'}>
            <h2 className="text-lg font-semibold">{store?.name ?? 'Connect WooCommerce'}</h2>
            <p className="text-sm text-muted-foreground">{origin}</p>
            {store && <>
                <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    {Object.entries({ 'Last connection check': date(store.checkedAt), 'Last sync': date(store.syncedAt),
                        'Catalog products': store.counts.products, 'Categories': store.counts.categories, 'Variations': store.counts.variations,
                        'Out of stock': store.counts.outOfStock, Currency: store.currency, 'Last webhook': date(store.lastWebhookAt) }).map(([label, value]) =>
                        <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{value}</dd></div>)}
                </dl>
                <p role="status">Synchronization {store.job.state}{running && ` · Page ${store.job.page}${store.job.pages ? ' of ' + store.job.pages : ''}`}</p>
                {store.job.error && <LoadError message={store.job.error}/>}
                <div className="flex flex-wrap gap-2">
                    {data.syncEnabled && (running ?
                        <Button variant="outline" disabled={busy} onClick={() => void action(child + '/cancel', json('POST', {}), 'Synchronization cancelled.')}>Cancel sync</Button> :
                        [true,false].map(full => <Button key={String(full)} variant="outline" disabled={busy}
                            onClick={() => void action(child + '/sync', json('POST', { full }), 'Synchronization queued.')}>{full ? 'Full sync' : 'Incremental sync'}</Button>))}
                    <Button variant="outline" disabled={busy} onClick={() => {
                        if (window.confirm('Disconnect this store and remove its synchronized catalog and job history?'))
                            void action(child, { method: 'DELETE' }, 'Store disconnected.');
                    }}>Disconnect</Button>
                </div>
            </>}
            <details open={!store}>
                <summary className="cursor-pointer font-medium">{store ? 'Test and rotate credentials' : 'Read-only API credentials'}</summary>
                <form onSubmit={connect} className="mt-3 grid gap-3 sm:grid-cols-3">
                    <label className={field}>Store name<Input name="name" required maxLength={120} defaultValue={store?.name}/></label>
                    <label className={field}>Consumer key<Input type="password" name="key" autoComplete="off" required maxLength={43}/></label>
                    <label className={field}>Consumer secret<Input type="password" name="secret" autoComplete="off" required maxLength={43}/></label>
                    <Button disabled={busy}>{store ? 'Verify and rotate key' : 'Verify and connect'}</Button>
                </form>
            </details>
        </section>}
        {store && <>
            <Settings key={id} store={store} bots={bots} save={settings => action(child, json('PATCH', settings), 'Shopping settings saved.')}/>
            {data?.syncEnabled && <section className={panel + ' space-y-3 p-5'}>
                <h2 className="text-lg font-semibold">Product webhooks</h2>
                <p>{store.webhookConfigured ? 'Secret configured' : 'No secret configured'}</p>
                <p className="break-all text-sm">{publicEnv().api}/webhooks/woocommerce/{id}</p>
                <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
                    event.preventDefault();
                    const secret = new FormData(event.currentTarget).get('secret');
                    void action(child + '/webhook', json('POST', { secret }), 'Webhook secret saved.', event.currentTarget);
                }}>
                    <label className={field}>Webhook secret<Input name="secret" type="password" required pattern="[a-fA-F0-9]{64}" maxLength={64} autoComplete="off"/></label>
                    <Button disabled={busy}>{store.webhookConfigured ? 'Rotate webhook secret' : 'Save webhook secret'}</Button>
                </form>
            </section>}
            <Catalog path={child} origin={store.origin} syncedAt={store.syncedAt}/>
        </>}
    </div>;
}

export function WooCommerce() {
    const { organizationId, website } = useWorkspace();
    const base = website && '/organizations/' + organizationId + '/websites/' + website.id;
    return <>
        <PageHeading title="Integrations" description="Connect WooCommerce and manage the shopping catalog for the selected website."/>
        {website && base ? <StoreManager key={base} base={base} origin={new URL(website.url).origin}/> :
            <p>Select a website to manage its integrations.</p>}
    </>;
}
