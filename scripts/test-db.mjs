import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) {
    console.error('TEST_DATABASE_URL is required. Use a disposable migrated Supabase database.');
    process.exit(1);
}

const files = ['tenant_isolation.sql', 'private_chat.sql', 'private_knowledge.sql', 'ai_quota.sql',
    'chatbot_builder.sql', 'widget_development.sql'];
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
    console.info('Database isolation and quota tests passed (fixtures rolled back).');
} catch {
    console.error('Database tests failed. Check database configuration and run the SQL locally for details.');
    process.exitCode = 1;
} finally {
    await client.end();
}
