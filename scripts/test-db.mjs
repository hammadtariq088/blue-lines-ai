import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { checkSupportRace } from './test-support-race.mjs';
import { checkWooWorker } from './test-woocommerce-worker.mjs';
import { checkKnowledgeWorker } from './test-knowledge-worker.mjs';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) {
    console.error('TEST_DATABASE_URL is required. Use a disposable migrated Supabase database.');
    process.exit(1);
}

const files = ['tenant_isolation.sql', 'private_chat.sql', 'private_knowledge.sql', 'hybrid_retrieval.sql', 'ai_quota.sql',
    'chatbot_builder.sql', 'widget_development.sql', 'production_runtime.sql', 'support_crm.sql', 'woocommerce.sql'];
const client = new pg.Client({ connectionString });

async function checkQuotaLock() {
    const contender = new pg.Client({ connectionString });
    await contender.connect();
    try {
        await client.query('begin');
        await client.query("select pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0))");
        for (const call of [
            "select public.widget_reserve(null,null,null,null,null,true,null,1,100000,'embedding')",
            "select public.knowledge_embed_finish(null,'{}')",
        ]) {
            await contender.query('begin');
            await contender.query("set local lock_timeout = '200ms'");
            await assert.rejects(contender.query(call), { code: '55P03' });
            await contender.query('rollback');
        }

        // Give the contender a valid private chat scope. The fixture is visible
        // to that transaction only and the lock holder does not access it.
        await contender.query(`
            begin;
            insert into auth.users(id,email)
            values ('a8111111-1111-4111-8111-111111111111','chat-lock@example.invalid');
            insert into public.organizations(id,name)
            values ('a8222222-2222-4222-8222-222222222222','Chat lock fixture');
            insert into public.organization_members(organization_id,user_id,role)
            values ('a8222222-2222-4222-8222-222222222222','a8111111-1111-4111-8111-111111111111','organization_owner');
            insert into public.websites(id,organization_id,name,url)
            values ('a8333333-3333-4333-8333-333333333333','a8222222-2222-4222-8222-222222222222','Chat lock site','https://chat-lock.example');
            set local role service_role;
            set local lock_timeout = '200ms';
        `);
        await assert.rejects(contender.query(`
            select public.chat_test_begin('a8222222-2222-4222-8222-222222222222','a8333333-3333-4333-8333-333333333333',
                'a8111111-1111-4111-8111-111111111111',gen_random_uuid(),gen_random_uuid(),'hello',1024,100000,1)
        `), { code: '55P03' });
        await contender.query('rollback');
    } finally {
        await client.query('rollback');
        await contender.end();
    }
}

async function checkIndependentBudgets() {
    const [tenant, site, actor, first, second] = Array.from({ length: 5 }, randomUUID);
    const workers = [new pg.Client({ connectionString }), new pg.Client({ connectionString })];
    const reserve = (worker, bot, thread) => worker.query(
        "select public.chat_test_begin($1,$2,$3,$4,$5,'hello',1024,1,1) as result",
        [tenant, site, actor, bot, thread]);
    try {
        await Promise.all(workers.map(worker => worker.connect()));
        await Promise.all(workers.map(worker => worker.query('set role service_role')));
        await client.query('insert into auth.users(id,email) values ($1,$2)', [actor, actor + '@example.invalid']);
        await client.query("insert into public.organizations(id,name) values ($1,'Quota race')", [tenant]);
        await client.query("insert into public.organization_members(organization_id,user_id,role) values ($1,$2,'organization_owner')", [tenant, actor]);
        await client.query("insert into public.websites(id,organization_id,name,url) values ($1,$2,'Quota site','https://quota.example')", [site, tenant]);
        for (const bot of [first, second]) {
            await client.query(`insert into public.chatbots(id,organization_id,website_id,name,configuration)
                values ($1,$2,$3,$4,'{"internalChat":{"dailyTokens":5000,"requestsPerMinute":10,"monthlyUsd":1}}')`,
                [bot, tenant, site, bot]);
        }
        const threads = Array.from({ length: 4 }, randomUUID);
        for (const [i, thread] of threads.entries()) {
            await client.query('insert into public.conversations(id,organization_id,chatbot_id,internal_user_id) values ($1,$2,$3,$4)',
                [thread, tenant, i < 2 ? first : second, actor]);
        }
        const competing = await Promise.allSettled(workers.map((worker, i) => reserve(worker, first, threads[i])));
        assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal(competing.find(result => result.status === 'rejected').reason.message, 'ai_chat_daily_tokens');
        const other = await reserve(workers[0], second, threads[2]);
        const turn = other.rows[0].result.turn;
        const finish = [tenant, second, threads[2], turn, { inputTokens: 22, outputTokens: 3, singleAttempt: true }];
        for (const worker of workers) {
            await worker.query('select public.ai_finish_unpublished($1,$2,$3,$4,$5)', finish);
        }
        const { rows: [charge] } = await client.query('select status,actual_tokens,estimated_usd from private.chat_test_turns where id=$1', [turn]);
        assert.equal(charge.status, 'failed');
        assert.equal(Number(charge.actual_tokens), 25);
        assert.equal(Number(charge.estimated_usd), 0.000028);
        await client.query('update private.ai_policy set output_rate=4');
        await client.query("update public.chatbots set configuration=jsonb_set(configuration,'{internalChat,monthlyUsd}','0.01') where id=$1", [second]);
        await assert.rejects(reserve(workers[0], second, threads[3]), { message: 'ai_chatbot_monthly_usd' });
        await client.query('update private.ai_policy set emergency_monthly_usd=0.01');
        await assert.rejects(reserve(workers[1], second, threads[3]), { message: 'ai_emergency_monthly_usd' });
    } finally {
        await Promise.allSettled(workers.map(worker => worker.end()));
        await client.query('update private.ai_policy set emergency_monthly_usd=1000000,output_rate=2');
        await client.query('delete from private.chat_test_turns where organization_id=$1', [tenant]);
        await client.query('delete from public.organizations where id=$1', [tenant]);
        await client.query('delete from auth.users where id=$1', [actor]);
    }
}

let installedPolicy = false;
try {
    await client.connect();
    const fixture = await client.query(`insert into private.ai_policy(input_rate,output_rate,embedding_rate,
        emergency_monthly_usd,default_monthly_usd,default_knowledge_tokens,default_catalog_tokens)
        values (1,2,100,1000000,10000,100000,100000) on conflict do nothing`);
    if (!fixture.rowCount) throw new Error('Use a fresh disposable database without an existing AI policy');
    installedPolicy = true;
    for (const file of files) {
        await client.query(await readFile(new URL('../supabase/tests/' + file, import.meta.url), 'utf8'));
    }
    await checkQuotaLock();
    await checkIndependentBudgets();
    await checkSupportRace(client, connectionString);
    await checkKnowledgeWorker(client, connectionString);
    await checkWooWorker(client, connectionString);
    console.info('Database isolation, CRM, support takeover, quota and concurrent worker tests passed (fixtures cleaned up).');
} catch (error) {
    console.error('Database test failure', error.code ?? error.name, error.stack?.split('\n').find(line => line.includes('test-db.mjs:')));
    console.error('Database tests failed. Check database configuration and run the SQL locally for details.');
    process.exitCode = 1;
} finally {
    if (installedPolicy) {
        await client.query('rollback');
        await client.query('delete from private.ai_policy');
    }
    await client.end();
}
