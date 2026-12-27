import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

export async function checkSupportRace(client, connectionString) {
    const agent = randomUUID();
    const tenant = randomUUID();
    const site = randomUUID();
    const bot = randomUUID();
    const publicId = randomUUID();
    const origin = 'https://concurrent-support.example.invalid';
    const fingerprint = 'b'.repeat(64);
    const connection = new pg.Client({ connectionString });
    await connection.connect();
    let pending;
    try {
        await client.query('insert into auth.users(id,email) values($1,$2)', [agent, agent + '@example.invalid']);
        await client.query("insert into public.organizations(id,name) values($1,'Concurrent support fixture')", [tenant]);
        await client.query("insert into public.organization_members(organization_id,user_id,role) values($1,$2,'support_agent')", [tenant, agent]);
        await client.query("insert into public.websites(id,organization_id,name,url) values($1,$2,'Support race',$3)", [site, tenant, origin]);
        await client.query(`insert into public.chatbots(id,organization_id,website_id,name,status,widget_public_id,published_at,published_widget,published_ai)
            values($1,$2,$3,'Support race','active',$4,now(),
                '{"domains":["concurrent-support.example.invalid"],"language":"en","name":"Race bot"}',
                '{"instructions":"Fixture","dailyTokens":110000,"requestsPerMinute":10}')`, [bot, tenant, site, publicId]);
        const opened = await client.query('select public.widget_open($1,$2,$3,$4,true) as result',
            [publicId, origin, new URL(origin).hostname, fingerprint]);
        const thread = opened.rows[0].result.session;
        const widget = (db, operation, payload) => db.query(
            'select public.support_widget($1,$2,$3,$4,$5,true,$6,$7) as result',
            [thread, tenant, site, bot, origin, operation, payload]);
        const key = randomUUID();
        const submit = db => db.query(
            "select public.widget_submit($1,$2,$3,$4,$5,true,true,$6,$7,'Race fixture',512) as result",
            [thread, tenant, site, bot, origin, key, fingerprint]);
        const deliveries = await Promise.all([submit(client), submit(connection)]);
        assert.equal(deliveries.filter(row => row.rows[0].result.duplicate).length, 1);
        const begin = deliveries.find(row => row.rows[0].result.turn);
        const counts = await client.query(`select
            (select count(*) from private.widget_messages where organization_id=$1 and session_id=$2) as messages,
            (select count(*) from private.chat_test_turns where organization_id=$1 and conversation_id=$2) as reservations`,
            [tenant, thread]);
        assert.deepEqual(counts.rows[0], { messages: '1', reservations: '1' });
        const { turn, revision } = begin.rows[0].result;
        await client.query('begin');
        await client.query('set local role authenticated');
        await client.query("select set_config('request.jwt.claim.sub',$1,true)", [agent]);
        await client.query("select public.support_conversation($1,$2,'write','{\"action\":\"takeover\"}')", [tenant, thread]);
        const payload = { turn, revision, result: 'completed', answer: 'Stale provider output', usage: {} };
        await connection.query("set lock_timeout = '200ms'");
        await assert.rejects(widget(connection, 'finish', payload), { code: '55P03' });
        await connection.query("set lock_timeout = '2s'");
        pending = widget(connection, 'finish', payload);
        await client.query('commit');
        assert.equal((await pending).rows[0].result.accepted, false);
        const messages = await widget(client, 'history', {});
        assert.deepEqual(messages.rows[0].result.messages.map(message => message.role), ['user']);
        const ledger = await client.query('select status from private.chat_test_turns where organization_id=$1 and id=$2', [tenant, turn]);
        assert.equal(ledger.rows[0].status, 'cancelled');
    } finally {
        await client.query('rollback');
        await pending?.catch(() => {});
        await connection.end();
        await client.query('delete from private.widget_limits where subject in ($1,$2,$3,$4)', [
            'open-ip:' + fingerprint, 'open-day:' + fingerprint, 'message-ip:' + fingerprint, 'open-bot:' + bot,
        ]);
        await client.query('delete from private.chat_test_turns where organization_id=$1', [tenant]);
        await client.query('delete from public.organizations where id=$1', [tenant]);
        await client.query('delete from auth.users where id=$1', [agent]);
    }
}
