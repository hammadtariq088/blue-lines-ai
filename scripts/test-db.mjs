import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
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

try {
    await client.connect();
    for (const file of files) {
        await client.query(await readFile(new URL('../supabase/tests/' + file, import.meta.url), 'utf8'));
    }
    await checkQuotaLock();
    await checkSupportRace(client, connectionString);
    await checkKnowledgeWorker(client, connectionString);
    await checkWooWorker(client, connectionString);
    console.info('Database isolation, CRM, support takeover, quota and concurrent worker tests passed (fixtures cleaned up).');
} catch {
    console.error('Database tests failed. Check database configuration and run the SQL locally for details.');
    process.exitCode = 1;
} finally {
    await client.end();
}
