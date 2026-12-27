import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

export async function checkWooWorker(admin, connectionString) {
    const [tenant, actor, site, store, bot] = Array.from({ length: 5 }, randomUUID);
    const workers = [new pg.Client({ connectionString }), new pg.Client({ connectionString })];
    const caller = new pg.Client({ connectionString });
    const clients = [...workers, caller];
    const runs = workers.map(() => randomUUID());
    const one = async (client, sql, params) => (await client.query(sql, params)).rows[0]?.value;
    const manage = (operation, payload) => one(caller, 'select public.woo_admin($1,$2,$3,$4) value',
        [tenant, site, operation, { id: store, ...payload }]);
    assert.equal(await one(admin, 'select exists(select 1 from private.woo_jobs where due_at is not null) value'), false,
        'Use a disposable database without scheduled WooCommerce jobs');
    try {
        await Promise.all(clients.map(client => client.connect()));
        await Promise.all(workers.map(worker => worker.query('set role service_role')));
        await caller.query('set role authenticated');
        await caller.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
        await admin.query('insert into auth.users(id,email) values ($1,$2)', [actor, actor + '@example.invalid']);
        await admin.query("insert into public.organizations(id,name) values ($1,'Woo race fixture')", [tenant]);
        await admin.query("insert into public.organization_members(organization_id,user_id,role) values ($1,$2,'organization_owner')", [tenant, actor]);
        await admin.query("insert into public.websites(id,organization_id,name,url) values ($1,$2,'Store fixture','https://woo.example.com')", [site, tenant]);
        await admin.query(`insert into public.chatbots(id,organization_id,website_id,name,status,published_at,published_ai,published_widget)
            values ($1,$2,$3,'Woo fixture','active',now(),'{"dailyTokens":50000,"catalogDailyTokens":1000}','{}')`, [bot, tenant, site]);
        await manage('connect', { name: 'Store fixture', origin: 'https://woo.example.com', originHost: 'woo.example.com',
            currency: 'PKR', credentials: 'v1.fixture' });
        await manage('settings', { intervalMinutes: 0, chatbotId: bot, excludedIds: [], inStockOnly: true, cards: true, cart: false, orderTracking: false });
        await manage('queue', { full: true });
        const claims = await Promise.all(workers.map((client, i) => one(client, 'select public.woo_claim($1) value', [runs[i]])));
        assert.equal(claims.filter(Boolean).length, 1);
        const activeRun = runs[claims.findIndex(Boolean)];
        const reserve = client => one(client, "select public.woo_embed($1,$2,$3,$4,'reserve',$5) value",
            [tenant, site, store, activeRun, { amount: 750 }]);
        const reservations = await Promise.allSettled(workers.map(reserve));
        assert.equal(reservations.filter(result => result.status === 'fulfilled' && typeof result.value === 'string').length, 1);
        assert.equal(reservations.find(result => result.status === 'rejected')?.reason.message, 'ai_catalog_daily_tokens');
        const mark = reservations.find(result => result.status === 'fulfilled').value;
        await workers[0].query('select public.knowledge_embed_finish($1,$2)', [mark, { inputTokens: 12, singleAttempt: true }]);
        assert.equal(await one(admin, 'select category value from private.chat_test_turns where id=$1', [mark]), 'catalog');
        assert.equal(typeof await reserve(workers[0]), 'string');
        await manage('cancel');
        assert.equal(await reserve(workers[0]), null);
        assert.equal(await one(workers[0], "select public.woo_checkpoint($1,$2,$3,$4,'page',$5) value",
            [tenant, site, store, activeRun, { page: 1, pages: 1, rows: [] }]), false);
    } finally {
        await Promise.allSettled(clients.map(client => client.end()));
        await admin.query('delete from private.chat_test_turns where organization_id=$1', [tenant]);
        await admin.query('delete from public.organizations where id=$1', [tenant]);
        await admin.query('delete from auth.users where id=$1', [actor]);
    }
}
