import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

export async function checkKnowledgeWorker(admin, connectionString) {
    const [tenant, site, actor, bot, outsideTenant, outsideSite, outsideActor] = Array.from({ length: 7 }, randomUUID);
    const [legacySource, retrySource, quotaSource, thirdSource, webSource] = Array.from({ length: 5 }, randomUUID);
    const workers = Array.from({ length: 3 }, () => new pg.Client({ connectionString }));
    const caller = new pg.Client({ connectionString });
    const services = [...workers, caller];
    const { rows: [settings] } = await admin.query('select enabled,crawl_enabled from private.knowledge_queue_settings');
    const one = async (client, sql, values) => (await client.query(sql, values)).rows[0]?.value;
    const jobRow = job => one(admin, 'select to_jsonb(j) value from private.knowledge_jobs j where id=$1', [job]);
    const queue = (source, approval = false) => one(caller, 'select public.queue_knowledge_source($1,$2,$3,$4) value',
        [tenant, site, source, approval]);
    const claim = (client, run, capacity = 2, crawl = false) => one(client,
        'select public.knowledge_claim_next($1,$2,30,2,$3) value', [run, capacity, crawl]);
    const work = (job, run, operation, payload = {}) => one(workers[0], 'select public.knowledge_work($1,$2,$3,$4) value',
        [job, run, operation, payload]);
    const cancel = (source, job) => one(caller, 'select public.cancel_knowledge_job($1,$2,$3,$4) value', [tenant, site, source, job]);
    const reserve = (job, run, batch, limit = 100000, requestedTenant = tenant, client = workers[0]) => one(client,
        'select public.knowledge_reserve_batch($1,$2,$3,$4,$5,$6,case when $7::int=1 then 100001 else 100 end,$7,$8) value',
        [requestedTenant, site, actor, bot, job, run, limit, batch]);
    const directory = () => one(caller, 'select public.knowledge_directory($1,$2) value', [tenant, site]);
    const makeDue = job => admin.query('update private.knowledge_jobs set available_at=clock_timestamp() where id=$1', [job]);
    const expire = job => admin.query("update private.knowledge_jobs set expires_at=clock_timestamp()-interval '1 second' where id=$1", [job]);

    assert(settings, 'The knowledge worker migration must be applied');
    assert.equal(await one(admin, "select exists(select 1 from private.knowledge_jobs where automatic and state in ('pending','processing')) value"), false,
        'Use a disposable database without active automatic jobs');
    try {
        await Promise.all(services.map(client => client.connect()));
        await Promise.all(workers.map(client => client.query('set role service_role')));
        await caller.query('set role authenticated');
        await caller.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
        await admin.query('insert into auth.users(id,email) values ($1,$2),($3,$4)',
            [actor, actor + '@example.invalid', outsideActor, outsideActor + '@example.invalid']);
        await admin.query("insert into public.organizations(id,name) values ($1,'Queue fixture'),($2,'Outside fixture')",
            [tenant, outsideTenant]);
        await admin.query("insert into public.organization_members(organization_id,user_id,role) values ($1,$2,'organization_owner'),($3,$4,'organization_owner')",
            [tenant, actor, outsideTenant, outsideActor]);
        await admin.query("insert into public.websites(id,organization_id,name,url) values ($1,$2,'Queue site','https://example.org'),($3,$4,'Other site','https://other.org')",
            [site, tenant, outsideSite, outsideTenant]);
        await admin.query(`insert into public.chatbots(id,organization_id,website_id,name,configuration)
            values ($1,$2,$3,'Queue bot','{"internalChat":{"dailyTokens":50000}}')`, [bot, tenant, site]);
        for (const source of [legacySource, retrySource, quotaSource, thirdSource, webSource]) {
            const payload = source === webSource ? { bot, title: 'Website fixture', type: 'url', location: 'https://example.org/' }
                : { bot, title: 'Manual fixture', type: 'manual', text: 'Fixture data' };
            await caller.query("select public.manage_knowledge_source($1,$2,$3,'create',$4)", [tenant, site, source, payload]);
        }
        const legacy = (await one(workers[0], "select public.knowledge_manage($1,$2,$3,'queue',$4,'{}') value",
            [tenant, site, actor, legacySource])).jobId;
        assert.equal((await jobRow(legacy)).automatic, false);

        await admin.query('update private.knowledge_queue_settings set enabled=false,crawl_enabled=false');
        await assert.rejects(queue(retrySource), { code: '55000' });
        assert.equal(await claim(workers[0], randomUUID()), null);
        await admin.query('update private.knowledge_queue_settings set enabled=true,crawl_enabled=false');
        assert.equal(await claim(workers[0], randomUUID()), null);
        await assert.rejects(queue(webSource, true), { code: '55000' });
        await admin.query('update private.knowledge_queue_settings set crawl_enabled=true');
        await assert.rejects(queue(webSource), { code: '22023' });
        const web = (await queue(webSource, true)).jobId;
        assert.equal(await claim(workers[0], randomUUID()), null);
        const webRun = randomUUID();
        assert.equal((await claim(workers[0], webRun, 2, true)).job, web);
        await cancel(webSource, web);
        await assert.rejects(work(web, webRun, 'commit', { reuse: true }), { code: '55P03' });

        await assert.rejects(one(caller, 'select public.knowledge_claim_next($1,2,30,2,true) value', [randomUUID()]), { code: '42501' });
        await assert.rejects(one(caller, 'select public.knowledge_directory($1,$2) value', [outsideTenant, outsideSite]), { code: '42501' });
        await assert.rejects(queue(randomUUID()), { code: 'P0002' });
        const retry = (await queue(retrySource)).jobId;
        await assert.rejects(queue(retrySource), { code: '55P03' });
        const quota = (await queue(quotaSource)).jobId;
        const third = (await queue(thirdSource)).jobId;

        const runs = workers.map(() => randomUUID());
        let tasks;
        await admin.query('begin');
        try {
            await admin.query('select 1 from public.knowledge_sources where id=$1 for update', [retrySource]);
            tasks = await Promise.all(workers.map((worker, index) => claim(worker, runs[index])));
        } finally {
            await admin.query('rollback');
        }
        assert.deepEqual(tasks.filter(Boolean).map(task => task.job).sort(), [quota, third].sort());
        assert.equal(tasks.filter(task => task === null).length, 1);
        const quotaRun = runs[tasks.findIndex(task => task?.job === quota)];
        const thirdRun = runs[tasks.findIndex(task => task?.job === third)];
        assert.equal(await claim(workers[0], randomUUID()), null);
        const expires = Date.parse((await jobRow(quota)).expires_at);
        await work(quota, quotaRun, 'check', { leaseSeconds: 90 });
        assert(Date.parse((await jobRow(quota)).expires_at) > expires);

        await work(third, thirdRun, 'progress', { stage: 'chunking', pagesExtracted: 0, chunksPlanned: 2 });
        const progress = (await directory()).find(source => source.id === thirdSource);
        assert.equal(progress.job.stage, 'chunking');
        assert.equal(progress.job.chunks_planned, 2);
        assert(progress.job.started_at && progress.job.heartbeat_at);
        await cancel(thirdSource, third);
        await assert.rejects(reserve(third, thirdRun, 0), { code: '55P03' });
        assert.equal((await directory()).find(source => source.id === thirdSource).job.state, 'cancelled');

        await assert.rejects(reserve(quota, quotaRun, 0, 100000, outsideTenant), { code: '55P03' });
        await assert.rejects(reserve(quota, quotaRun, 0, 1), { code: '54000' });
        assert.equal((await jobRow(quota)).reserved_batches, 0);
        const competingReservations = await Promise.allSettled([
            reserve(quota, quotaRun, 0),
            reserve(quota, quotaRun, 0, 100000, tenant, workers[1]),
        ]);
        const accepted = competingReservations.filter(result => result.status === 'fulfilled');
        const rejected = competingReservations.filter(result => result.status === 'rejected');
        assert.equal(accepted.length, 1);
        assert.equal(rejected.length, 1);
        assert.equal(rejected[0].reason.code, '55P03');
        const mark = accepted[0].value;
        await assert.rejects(reserve(quota, quotaRun, 2), { code: '55P03' });
        await workers[0].query('select public.knowledge_embed_finish($1,$2)', [mark,
            { inputTokens: 12, singleAttempt: true, model: 'fixture', estimatedUsd: 0.00001 }]);
        const usage = await one(admin, 'select to_jsonb(t) value from private.chat_test_turns t where id=$1', [mark]);
        assert.equal(usage.actual_tokens, 12);
        assert.equal(usage.category, 'knowledge');
        assert.equal(usage.reserved_tokens, 100);
        assert.equal(await one(admin, 'select count(*)::int value from private.chat_test_turns where chatbot_id=$1', [bot]), 1);

        await expire(quota);
        await admin.query("update private.knowledge_jobs set available_at=clock_timestamp()+interval '1 minute' where id=$1", [retry]);
        assert.equal(await claim(workers[0], randomUUID()), null);
        await makeDue(retry);
        assert.equal((await jobRow(quota)).state, 'failed');
        assert.equal((await jobRow(quota)).reserved_batches, 1);
        await assert.rejects(work(quota, quotaRun, 'check'), { code: '55P03' });

        const firstRun = randomUUID();
        assert.equal((await claim(workers[0], firstRun)).job, retry);
        await expire(retry);
        assert.equal(await claim(workers[0], randomUUID()), null);
        const delayed = await jobRow(retry);
        assert.equal(delayed.state, 'pending');
        assert(Date.parse(delayed.available_at) > Date.now());
        await makeDue(retry);
        const nextRun = randomUUID();
        assert.equal((await claim(workers[1], nextRun)).job, retry);
        await assert.rejects(work(retry, firstRun, 'commit', { reuse: true }), { code: '55P03' });
        await work(retry, nextRun, 'fail', { retryable: true, message: 'Fixture transient failure' });
        const exhausted = await jobRow(retry);
        assert.equal(exhausted.state, 'failed');
        assert.equal(exhausted.attempts, 2);
        assert(exhausted.finished_at);
        assert.equal(await claim(workers[0], randomUUID()), null);

        const replacement = (await queue(thirdSource)).jobId;
        await assert.rejects(cancel(thirdSource, third), { code: 'P0002' });
        const finalRun = randomUUID();
        assert.equal((await claim(workers[0], finalRun)).job, replacement);
        await work(replacement, finalRun, 'progress', { stage: 'indexing', chunksPlanned: 1, chunksEmbedded: 1 });
        await work(replacement, finalRun, 'commit', {
            model: 'fixture', documents: [{ title: 'Fixture', hash: 'fixture', signature: 'fixture', chunks: [
                { text: 'Indexed fixture', index: 0, vector: [1, ...Array(1535).fill(0)] },
            ] }],
        });
        const committed = (await directory()).find(source => source.id === thirdSource);
        assert.equal(committed.job.state, 'ready');
        assert.equal(committed.indexed_chunks, 1);
        assert.equal(committed.indexed_pages, 0);
        assert(committed.job.finished_at);
        assert.equal((await jobRow(legacy)).state, 'pending');

        const websiteJob = (await queue(webSource, true)).jobId;
        const websiteRun = randomUUID();
        assert.equal((await claim(workers[0], websiteRun, 2, true)).job, websiteJob);
        const vector = [1, ...Array(1535).fill(0)];
        await work(websiteJob, websiteRun, 'commit', {
            websiteUrl: 'https://example.org', model: 'fixture',
            documents: [{ title: 'Fixture page', url: 'https://example.org/', hash: 'fixture-page',
                signature: 'fixture-page', chunks: [
                    { text: 'First passage', index: 0, vector }, { text: 'Second passage', index: 1, vector },
                ] }],
        });
        const indexedWebsite = (await directory()).find(source => source.id === webSource);
        assert.equal(indexedWebsite.indexed_pages, 1);
        assert.equal(indexedWebsite.indexed_chunks, 2);
    } finally {
        await Promise.all(services.map(client => client.end()));
        await admin.query('delete from private.chat_test_turns where organization_id=$1', [tenant]);
        await admin.query('delete from public.organizations where id in ($1,$2)', [tenant, outsideTenant]);
        await admin.query('delete from auth.users where id in ($1,$2)', [actor, outsideActor]);
        await admin.query('update private.knowledge_queue_settings set enabled=$1,crawl_enabled=$2', [settings.enabled, settings.crawl_enabled]);
    }
}
