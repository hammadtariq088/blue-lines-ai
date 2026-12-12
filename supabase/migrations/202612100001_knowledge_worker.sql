-- Existing jobs stay manual-only. Caller authorization and the queue switch are
-- enforced in PostgreSQL because authenticated callers can reach PostgREST directly.
create table private.knowledge_queue_settings (
    singleton boolean primary key default true check (singleton),
    enabled boolean not null default false,
    crawl_enabled boolean not null default false check (not crawl_enabled or enabled)
);
alter table private.knowledge_queue_settings enable row level security;
revoke all on private.knowledge_queue_settings from public,anon,authenticated,service_role;
insert into private.knowledge_queue_settings default values;

alter table private.knowledge_jobs
    add column automatic boolean not null default false,
    add column attempts integer not null default 0 check (attempts between 0 and 5),
    add column max_attempts integer not null default 1 check (max_attempts between 1 and 5),
    add column available_at timestamptz not null default now(),
    add column started_at timestamptz,
    add column finished_at timestamptz,
    add column heartbeat_at timestamptz,
    add column stage text check (stage in ('crawling','extracting','chunking','embedding','indexing')),
    add column pages_extracted integer not null default 0 check (pages_extracted between 0 and 12),
    add column chunks_planned integer not null default 0 check (chunks_planned between 0 and 48),
    add column chunks_embedded integer not null default 0 check (chunks_embedded between 0 and chunks_planned),
    add column reserved_batches integer not null default 0 check (reserved_batches >= 0);
create index knowledge_jobs_available on private.knowledge_jobs(available_at,created_at,id)
    where automatic and state='pending';
create unique index knowledge_jobs_unique_lease on private.knowledge_jobs(lease) where state='processing';
create index knowledge_jobs_leases on private.knowledge_jobs(expires_at) where state='processing';

create function public.queue_knowledge_source(tenant uuid,site uuid,source uuid,crawl_approved boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k public.knowledge_sources%rowtype; settings private.knowledge_queue_settings%rowtype;
    result jsonb;
begin
    perform private.assert_chat_test_scope(tenant,site,auth.uid());
    select * into settings from private.knowledge_queue_settings where singleton;
    if settings.enabled is distinct from true then raise exception 'knowledge_queue_disabled' using errcode='55000'; end if;
    select s.* into k from public.knowledge_sources s
    where s.organization_id=tenant and s.website_id=site and s.id=source and s.source_type is not null for update;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    if k.source_type in ('url','sitemap') then
        if not settings.crawl_enabled then raise exception 'knowledge_crawl_disabled' using errcode='55000'; end if;
        if crawl_approved is distinct from true then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    end if;
    -- An expired automatic lease still belongs to the recovery policy.
    if exists(select 1 from private.knowledge_jobs j where j.id=k.job_id and j.organization_id=tenant
        and j.website_id=site and j.source_id=source and j.automatic and j.state='processing') then
        raise exception 'knowledge_busy' using errcode='55P03';
    end if;
    result := public.knowledge_manage(tenant,site,auth.uid(),'queue',source,'{}');
    update private.knowledge_jobs j set automatic=true
    where j.id=(result->>'jobId')::uuid and j.organization_id=tenant and j.website_id=site and j.source_id=source;
    return result;
end;
$$;
revoke all on function public.queue_knowledge_source(uuid,uuid,uuid,boolean) from public,anon;
grant execute on function public.queue_knowledge_source(uuid,uuid,uuid,boolean) to authenticated;

create function public.cancel_knowledge_job(tenant uuid,site uuid,source uuid,job uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
    perform private.assert_chat_test_scope(tenant,site,auth.uid());
    perform 1 from public.knowledge_sources s where s.organization_id=tenant and s.website_id=site
        and s.id=source and s.job_id=job for update;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    perform public.knowledge_manage(tenant,site,auth.uid(),'cancel',source,'{}');
end;
$$;
revoke all on function public.cancel_knowledge_job(uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.cancel_knowledge_job(uuid,uuid,uuid,uuid) to authenticated;

create function private.knowledge_terminal_timestamp() returns trigger
language plpgsql set search_path='' as $$
begin
    if new.state in ('ready','failed','cancelled') and new.state is distinct from old.state then
        new.finished_at := clock_timestamp();
        new.lease := null;
        new.expires_at := null;
    end if;
    return new;
end;
$$;
revoke all on function private.knowledge_terminal_timestamp() from public,anon,authenticated;
create trigger knowledge_terminal_timestamp before update of state on private.knowledge_jobs
for each row execute function private.knowledge_terminal_timestamp();

create function public.knowledge_directory(tenant uuid,site uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
    perform private.assert_chat_test_scope(tenant,site,auth.uid());
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id',s.id,'chatbot_id',s.chatbot_id,'source_type',s.source_type,'title',s.title,'status',s.status,
            'location',s.location,'job_id',s.job_id,'failure',s.failure,'file_ready',s.file_ready,'created_at',s.created_at,
            'indexed_pages',indexed.pages,'indexed_chunks',indexed.chunks,
            'job',case when j.id is not null then jsonb_build_object(
                'state',j.state,'stage',j.stage,'attempts',j.attempts,'automatic',j.automatic,'queued_at',j.created_at,
                'started_at',j.started_at,'finished_at',j.finished_at,'heartbeat_at',j.heartbeat_at,
                'next_attempt_at',case when j.state='pending' and j.attempts>0 then j.available_at end,
                'pages_extracted',j.pages_extracted,'chunks_planned',j.chunks_planned,'chunks_embedded',j.chunks_embedded
            ) end
        ) order by s.created_at desc,s.id)
        from (select k.* from public.knowledge_sources k where k.organization_id=tenant and k.website_id=site
              and k.source_type is not null order by k.created_at desc,k.id limit 50) s
        left join private.knowledge_jobs j on j.id=s.job_id and j.organization_id=s.organization_id
            and j.website_id=s.website_id and j.source_id=s.id
        cross join lateral (
            select count(distinct d.source_url) as pages,
                count(c.id) as chunks
            from public.documents d join public.document_chunks c on c.organization_id=d.organization_id
                and c.document_id=d.id and c.embedding is not null
            where d.organization_id=s.organization_id and d.knowledge_source_id=s.id
        ) indexed
    ),'[]'::jsonb);
end;
$$;
revoke all on function public.knowledge_directory(uuid,uuid) from public,anon;
grant execute on function public.knowledge_directory(uuid,uuid) to authenticated;

-- Keep the existing claim payload and transactional document commit. All callers
-- now pass through the lease and progress checks below.
alter function public.knowledge_work(uuid,uuid,text,jsonb) set schema private;
alter function private.knowledge_work(uuid,uuid,text,jsonb) rename to knowledge_work_core;
revoke all on function private.knowledge_work_core(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;

create function private.knowledge_finish_attempt(j private.knowledge_jobs, retryable boolean, failure text) returns void
language plpgsql set search_path='' as $$
declare retry boolean := retryable and j.automatic and j.attempts<j.max_attempts and j.reserved_batches=0;
begin
    update private.knowledge_jobs a set state=case when retry then 'pending' else 'failed' end,
        stage=null,lease=null,expires_at=null,
        available_at=case when retry then clock_timestamp()+interval '30 seconds' * power(2,greatest(j.attempts-1,0))
                          else a.available_at end
    where a.id=j.id and a.organization_id=j.organization_id and a.website_id=j.website_id and a.source_id=j.source_id;
    update public.knowledge_sources s set status=case when retry then 'pending' else 'failed' end,failure=knowledge_finish_attempt.failure
    where s.id=j.source_id and s.organization_id=j.organization_id and s.website_id=j.website_id and s.job_id=j.id;
end;
$$;
revoke all on function private.knowledge_finish_attempt(private.knowledge_jobs,boolean,text) from public,anon,authenticated,service_role;

create function private.knowledge_claim(j private.knowledge_jobs, k public.knowledge_sources, run uuid, lease_seconds integer,
    attempt_limit integer) returns jsonb
language plpgsql set search_path='' as $$
declare task jsonb;
begin
    perform private.assert_chat_test_scope(j.organization_id,j.website_id,j.actor);
    if not exists(select 1 from public.chatbots b where b.organization_id=j.organization_id and b.website_id=j.website_id
        and b.id=k.chatbot_id and b.configuration->'internalChat' is not null and b.status<>'paused') then
        raise exception 'knowledge_chatbot_unavailable' using errcode='42501';
    end if;
    task := private.knowledge_work_core(j.id,run,'claim','{}');
    update private.knowledge_jobs a set attempts=a.attempts+1,
        max_attempts=case when a.attempts=0 then attempt_limit else a.max_attempts end,
        started_at=coalesce(a.started_at,clock_timestamp()),heartbeat_at=clock_timestamp(),
        expires_at=clock_timestamp()+make_interval(secs=>lease_seconds),
        stage=case when k.source_type in ('url','sitemap') then 'crawling' else 'extracting' end,
        pages_extracted=0,chunks_planned=0,chunks_embedded=0
    where a.id=j.id and a.organization_id=j.organization_id and a.website_id=j.website_id and a.source_id=j.source_id;
    update public.knowledge_sources s set failure=null
    where s.id=k.id and s.organization_id=j.organization_id and s.website_id=j.website_id and s.job_id=j.id;
    return task || jsonb_build_object('job',j.id);
end;
$$;
revoke all on function private.knowledge_claim(private.knowledge_jobs,public.knowledge_sources,uuid,integer,integer)
    from public,anon,authenticated,service_role;

create function public.knowledge_claim_next(run uuid, concurrency integer, lease_seconds integer, attempt_limit integer, crawl boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.knowledge_jobs%rowtype; k public.knowledge_sources%rowtype;
    candidate record; settings private.knowledge_queue_settings%rowtype;
begin
    if run is null or concurrency is null or concurrency not between 1 and 8
        or lease_seconds is null or lease_seconds not between 15 and 180
        or attempt_limit is null or attempt_limit not between 1 and 5 or crawl is null then
        raise exception 'knowledge_invalid' using errcode='22023';
    end if;
    select * into settings from private.knowledge_queue_settings where singleton;
    if settings.enabled is distinct from true then return null; end if;
    -- Capacity checks serialize across workers. Lock sources before their jobs,
    -- matching management and commit, and skip sources busy with those writes.
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-knowledge-claims',0));
    for candidate in
        select a.id,a.organization_id,a.website_id,a.source_id from private.knowledge_jobs a
        join public.knowledge_sources s on s.organization_id=a.organization_id and s.website_id=a.website_id
            and s.id=a.source_id and s.job_id=a.id
        where a.automatic and a.state='processing' and a.expires_at<=clock_timestamp()
        order by a.expires_at,a.id limit 20 for update of s skip locked
    loop
        select a.* into j from private.knowledge_jobs a where a.id=candidate.id and a.organization_id=candidate.organization_id
          and a.website_id=candidate.website_id and a.source_id=candidate.source_id for update;
        if j.state='processing' and j.expires_at<=clock_timestamp() then
            perform private.knowledge_finish_attempt(j,true,case when j.reserved_batches>0 then
                'The worker stopped after reserving embedding tokens. Review usage before queueing a fresh job.'
                else 'The worker lease expired. Check worker availability before retrying.' end);
        end if;
    end loop;
    if exists(select 1 from private.knowledge_jobs a where a.lease=run and a.state='processing')
        or (select count(*) from private.knowledge_jobs a where a.state='processing' and a.expires_at>clock_timestamp())>=concurrency then
        return null;
    end if;
    for candidate in
        select a.id,a.organization_id,a.website_id,a.source_id from private.knowledge_jobs a
        join public.knowledge_sources s on s.organization_id=a.organization_id and s.website_id=a.website_id
            and s.id=a.source_id and s.job_id=a.id
        where a.automatic and a.state='pending' and a.available_at<=clock_timestamp()
          and (s.source_type not in ('url','sitemap') or (crawl and settings.crawl_enabled))
        order by a.available_at,a.created_at,a.id limit 8 for update of s skip locked
    loop
        select a.* into j from private.knowledge_jobs a where a.id=candidate.id and a.organization_id=candidate.organization_id
          and a.website_id=candidate.website_id and a.source_id=candidate.source_id for update;
        if not found or j.state<>'pending' or j.available_at>clock_timestamp() then continue; end if;
        select s.* into k from public.knowledge_sources s where s.id=j.source_id and s.organization_id=j.organization_id
          and s.website_id=j.website_id and s.job_id=j.id;
        begin
            return private.knowledge_claim(j,k,run,lease_seconds,attempt_limit);
        exception when insufficient_privilege or no_data_found then
            perform private.knowledge_finish_attempt(j,false,
                'The queued owner or chatbot no longer has indexing access. Check organization permissions and chatbot status, then queue again.');
        end;
    end loop;
    return null;
end;
$$;
revoke all on function public.knowledge_claim_next(uuid,integer,integer,integer,boolean) from public,anon,authenticated;
grant execute on function public.knowledge_claim_next(uuid,integer,integer,integer,boolean) to service_role;

create function public.knowledge_work(job uuid,run uuid,operation text,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j private.knowledge_jobs%rowtype; k public.knowledge_sources%rowtype;
    seconds integer := coalesce((payload->>'leaseSeconds')::integer,60);
    capacity integer := coalesce((payload->>'concurrency')::integer,1);
    next_stage text := payload->>'stage';
    paused boolean;
begin
    if run is null or operation is null or seconds not between 15 and 180 or capacity not between 1 and 8 then
        raise exception 'knowledge_invalid' using errcode='22023';
    end if;
    if operation='claim' then
        perform pg_advisory_xact_lock(hashtextextended('blue-lines-knowledge-claims',0));
    end if;
    select a.* into j from private.knowledge_jobs a where a.id=job;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    select s.* into k from public.knowledge_sources s where s.id=j.source_id and s.organization_id=j.organization_id
        and s.website_id=j.website_id and s.job_id=job for update;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    select a.* into j from private.knowledge_jobs a where a.id=job and a.organization_id=k.organization_id
        and a.website_id=k.website_id and a.source_id=k.id for update;
    if operation='claim' then
        if j.state<>'pending' or j.available_at>clock_timestamp()
            or (select count(*) from private.knowledge_jobs a where a.state='processing' and a.expires_at>clock_timestamp())>=capacity then
            raise exception 'knowledge_busy' using errcode='55P03';
        end if;
        return private.knowledge_claim(j,k,run,seconds,1);
    end if;
    if j.state<>'processing' or j.lease is distinct from run or j.expires_at<=clock_timestamp() then
        raise exception 'knowledge_busy' using errcode='55P03';
    end if;
    if operation='fail' then
        -- The worker supplies allowlisted diagnostics, never upstream response bodies.
        perform private.knowledge_finish_attempt(j,coalesce(payload->'retryable'='true'::jsonb,false),
            coalesce(nullif(left(payload->>'message',400),''),case payload->>'reason'
                when 'budget' then 'Embedding quota was reached'
                when 'timeout' then 'Indexing was interrupted or timed out'
                else 'Indexing failed or network access was unavailable' end));
        return '{}'::jsonb;
    end if;
    perform private.assert_chat_test_scope(j.organization_id,j.website_id,j.actor);
    select b.status='paused' or b.configuration->'internalChat' is null into paused from public.chatbots b
        where b.organization_id=j.organization_id and b.website_id=j.website_id and b.id=k.chatbot_id;
    if paused is distinct from false then raise exception 'knowledge_chatbot_unavailable' using errcode='42501'; end if;
    if operation='check' then
        update private.knowledge_jobs a set heartbeat_at=clock_timestamp(),
            expires_at=clock_timestamp()+make_interval(secs=>seconds)
        where a.id=j.id and a.organization_id=j.organization_id and a.website_id=j.website_id and a.source_id=j.source_id;
        return '{}'::jsonb;
    elsif operation='progress' then
        if next_stage is null or next_stage not in ('crawling','extracting','chunking','embedding','indexing') then
            raise exception 'knowledge_invalid' using errcode='22023';
        end if;
        update private.knowledge_jobs a set stage=next_stage,
            pages_extracted=greatest(a.pages_extracted,(payload->>'pagesExtracted')::integer),
            chunks_planned=greatest(a.chunks_planned,(payload->>'chunksPlanned')::integer),
            chunks_embedded=greatest(a.chunks_embedded,(payload->>'chunksEmbedded')::integer)
        where a.id=j.id and a.organization_id=j.organization_id and a.website_id=j.website_id and a.source_id=j.source_id;
        return '{}'::jsonb;
    elsif operation='commit' then
        return private.knowledge_work_core(job,run,operation,payload);
    end if;
    raise exception 'knowledge_invalid' using errcode='22023';
end;
$$;
revoke all on function public.knowledge_work(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.knowledge_work(uuid,uuid,text,jsonb) to service_role;

-- The existing shared ledger still owns limits and settlement. A leased job
-- advances its batch ordinal in the transaction that creates the hold. A replay
-- must not get a reservation ID since that would authorize a second provider call.
alter function public.knowledge_reserve(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text) set schema private;
revoke all on function private.knowledge_reserve(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text)
    from public,anon,authenticated,service_role;

create function public.knowledge_reserve(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid,job uuid,run uuid,
    amount integer,project_limit integer,mode text) returns uuid
language plpgsql security definer set search_path='' as $$
begin
    if job is not null and exists(select 1 from private.knowledge_jobs a where a.id=job and a.organization_id=tenant
        and a.website_id=site and a.automatic) then
        raise exception 'knowledge_batch_required' using errcode='22023';
    end if;
    return private.knowledge_reserve(tenant,site,actor,bot,thread,job,run,amount,project_limit,mode);
end;
$$;
revoke all on function public.knowledge_reserve(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text)
    from public,anon,authenticated;
grant execute on function public.knowledge_reserve(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text) to service_role;

create function public.knowledge_reserve_batch(tenant uuid,site uuid,actor uuid,bot uuid,job uuid,run uuid,
    amount integer,project_limit integer,batch integer) returns uuid
language plpgsql security definer set search_path='' as $$
declare j private.knowledge_jobs%rowtype; mark uuid;
begin
    if batch is null or batch not between 0 and 47 then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    -- Keep the existing budget -> job lock order.
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    select a.* into j from private.knowledge_jobs a where a.id=job and a.organization_id=tenant and a.website_id=site
        and a.actor=knowledge_reserve_batch.actor and a.lease=run and a.state='processing' and a.expires_at>clock_timestamp()
        for update;
    if not found or j.reserved_batches<>batch then raise exception 'knowledge_busy' using errcode='55P03'; end if;
    mark := private.knowledge_reserve(tenant,site,actor,bot,null,job,run,amount,project_limit,'embedding');
    update private.knowledge_jobs a set reserved_batches=j.reserved_batches+1
        where a.id=j.id and a.organization_id=tenant and a.website_id=site and a.source_id=j.source_id;
    return mark;
end;
$$;
revoke all on function public.knowledge_reserve_batch(uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,integer)
    from public,anon,authenticated;
grant execute on function public.knowledge_reserve_batch(uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,integer) to service_role;
