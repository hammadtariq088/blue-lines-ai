-- Phase 4 private development infrastructure. Existing sources remain out of retrieval until explicitly assigned.
create unique index knowledge_chatbot_scope on public.chatbots(organization_id,website_id,id);
create unique index knowledge_source_scope on public.knowledge_sources(organization_id,website_id,id);
alter table public.knowledge_sources
    add column chatbot_id uuid,
    add column title text,
    add column source_type text check (source_type in ('url','sitemap','pdf','txt','manual','faq')),
    add column manual_text text,
    add column storage_key text,
    add column file_ready boolean not null default false,
    add column job_id uuid,
    add column failure text,
    add column indexed_website_url text,
    add constraint knowledge_chatbot_website_fk foreign key(organization_id,website_id,chatbot_id)
        references public.chatbots(organization_id,website_id,id) on delete cascade;
create index knowledge_sources_bot_ready on public.knowledge_sources(organization_id,website_id,chatbot_id,id) where status='ready';
alter table public.documents add column content_hash text, add column source_url text, add column embedding_model text, add column index_signature text;
create unique index knowledge_document_hash_scope on public.documents(organization_id,knowledge_source_id,content_hash) where content_hash is not null;
alter table public.messages add column citations jsonb not null default '[]'::jsonb;

-- Deny this bucket to browser roles even if other permissive Storage policies exist.
update storage.buckets set public=false where id='knowledge-documents';
create policy knowledge_private_bucket on storage.objects as restrictive for all to anon,authenticated
using (bucket_id <> 'knowledge-documents') with check (bucket_id <> 'knowledge-documents');

-- Raw indexed content and vectors are available only to the scoped retrieval RPC.
revoke select on public.documents, public.document_chunks, public.knowledge_sources from authenticated;
grant select(id,organization_id,website_id,chatbot_id,kind,status,created_at,title,source_type,location,job_id,failure,file_ready)
    on public.knowledge_sources to authenticated;

create table private.knowledge_jobs (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    website_id uuid not null,
    source_id uuid not null,
    actor uuid not null references auth.users(id) on delete cascade,
    state text not null default 'pending' check (state in ('pending','processing','ready','failed','cancelled')),
    lease uuid,
    expires_at timestamptz,
    created_at timestamptz not null default now(),
    foreign key(organization_id,website_id,source_id)
        references public.knowledge_sources(organization_id,website_id,id) on delete cascade
);
create index knowledge_jobs_source on private.knowledge_jobs(source_id,created_at desc);
alter table private.knowledge_jobs enable row level security;
revoke all on private.knowledge_jobs from public,anon,authenticated;

create table private.knowledge_storage_cleanup (
    path text primary key,
    created_at timestamptz not null default now()
);
alter table private.knowledge_storage_cleanup enable row level security;
revoke all on private.knowledge_storage_cleanup from public,anon,authenticated;

create function private.enq_knowledge_cleanup() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    if old.storage_key is not null then
        insert into private.knowledge_storage_cleanup(path) values(old.storage_key) on conflict do nothing;
    end if;
    return old;
end;
$$;
revoke all on function private.enq_knowledge_cleanup() from public,anon,authenticated;
create trigger knowledge_storage_delete before delete on public.knowledge_sources
for each row execute function private.enq_knowledge_cleanup();

create function public.knowledge_dimensions() returns integer
language sql stable security definer set search_path='' as $$
    select a.atttypmod from pg_catalog.pg_attribute a
    where a.attrelid='public.document_chunks'::regclass and a.attname='embedding' and a.atttypid='extensions.vector'::regtype and not a.attisdropped
$$;

create function public.knowledge_manage(tenant uuid,site uuid,actor uuid,operation text,source uuid,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
    k public.knowledge_sources%rowtype;
    typ text := payload->>'type';
    bot uuid := (payload->>'bot')::uuid;
    new_job uuid;
    queued_path text;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if operation not in ('create','edit','uploaded','queue','cancel','delete','detail') then
        raise exception 'knowledge_invalid' using errcode='22023';
    end if;
    if operation <> 'create' then
        select s.* into k from public.knowledge_sources s
        where s.organization_id=tenant and s.website_id=site and s.id=source and s.source_type is not null for update;
        if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    end if;
    if operation='detail' then
        return jsonb_build_object('id',k.id,'type',k.source_type,'bot',k.chatbot_id,'title',k.title,
            'location',k.location,'text',k.manual_text);
    end if;
    if operation in ('create','edit') then
        if bot is null or not exists(select 1 from public.chatbots b where b.organization_id=tenant and b.website_id=site and b.id=bot)
           or typ is null or typ not in ('manual','faq','url','sitemap','pdf','txt')
           or length(trim(coalesce(payload->>'title',''))) not between 2 and 180
           or (typ in ('url','sitemap') and (length(coalesce(payload->>'location','')) not between 9 and 1800
               or payload->>'location' not like 'https://%'))
           or (typ in ('manual','faq') and length(trim(coalesce(payload->>'text',''))) not between 1 and 5000) then
            raise exception 'knowledge_invalid' using errcode='22023';
        end if;
        if operation='create' then
            perform pg_advisory_xact_lock(hashtextextended('knowledge-sources:'||site::text,0));
            if (select count(*) from public.knowledge_sources s where s.organization_id=tenant and s.website_id=site and s.source_type is not null)>=50 then
                raise exception 'knowledge_source_limit' using errcode='54000';
            end if;
            if typ in ('pdf','txt') then queued_path := tenant::text || '/' || site::text || '/' || source::text || '.' || typ; end if;
            insert into public.knowledge_sources(id,organization_id,website_id,chatbot_id,title,kind,source_type,location,manual_text,storage_key)
            values(source,tenant,site,bot,payload->>'title',case when typ in ('pdf','txt') then 'upload' when typ in ('url','sitemap') then 'url' else 'text' end,
                typ,payload->>'location',payload->>'text',queued_path);
        else
            if typ <> k.source_type then raise exception 'knowledge_invalid' using errcode='22023'; end if;
            update private.knowledge_jobs j set state='cancelled' where j.id=k.job_id and j.state in ('pending','processing');
            delete from public.documents d where d.organization_id=tenant and d.knowledge_source_id=source;
            update public.knowledge_sources s set title=payload->>'title',chatbot_id=bot,location=payload->>'location',
                manual_text=payload->>'text',status='pending',job_id=null,failure=null where s.id=source;
        end if;
    elsif operation='uploaded' then
        if k.source_type not in ('pdf','txt') or k.file_ready then raise exception 'knowledge_invalid' using errcode='22023'; end if;
        update public.knowledge_sources s set file_ready=true where s.id=source;
    elsif operation='queue' then
        if k.storage_key is not null and not k.file_ready then raise exception 'knowledge_invalid' using errcode='22023'; end if;
        if not exists(select 1 from public.chatbots b where b.organization_id=tenant and b.website_id=site and b.id=k.chatbot_id
          and b.configuration->'internalChat' is not null and b.status<>'paused') then
            raise exception 'knowledge_invalid' using errcode='22023';
        end if;
        if exists(select 1 from private.knowledge_jobs j where j.id=k.job_id and
            (j.state='pending' or (j.state='processing' and j.expires_at > clock_timestamp()))) then
            raise exception 'knowledge_busy' using errcode='55P03';
        end if;
        update private.knowledge_jobs j set state='failed' where j.id=k.job_id and j.state='processing';
        insert into private.knowledge_jobs(organization_id,website_id,source_id,actor)
        values(tenant,site,source,actor) returning id into new_job;
        update public.knowledge_sources s set status='pending',job_id=new_job,failure=null where s.id=source;
    elsif operation='cancel' then
        update private.knowledge_jobs j set state='cancelled' where j.id=k.job_id and j.state in ('pending','processing');
        if k.job_id is not null and k.status in ('pending','processing') then
            update public.knowledge_sources s set status='failed',failure='Cancelled' where s.id=source;
        end if;
    else
        delete from public.knowledge_sources s where s.id=source and s.organization_id=tenant and s.website_id=site;
        return jsonb_build_object('id',source,'path',k.storage_key);
    end if;
    return jsonb_build_object('id',source,'path',queued_path,'jobId',new_job);
end;
$$;

create function public.knowledge_work(job uuid,run uuid,operation text,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
    j private.knowledge_jobs%rowtype;
    k public.knowledge_sources%rowtype;
    doc jsonb;
    row_data jsonb;
    doc_id uuid;
    website_url text;
begin
    select a.* into j from private.knowledge_jobs a where a.id=job;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    select s.* into k from public.knowledge_sources s where s.id=j.source_id and s.job_id=job for update;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    select a.* into j from private.knowledge_jobs a where a.id=job for update;
    if operation='fail' and j.state='processing' and j.lease=run then
        update private.knowledge_jobs a set state='failed' where a.id=job;
        update public.knowledge_sources s set status='failed',failure=case payload->>'reason'
            when 'budget' then 'Embedding quota was reached'
            when 'timeout' then 'Indexing was interrupted or timed out'
            else 'Indexing failed or network access was unavailable' end where s.id=k.id;
        return '{}'::jsonb;
    end if;
    perform private.assert_chat_test_scope(j.organization_id,j.website_id,j.actor);
    if operation='claim' then
        if j.state<>'pending' or run is null then raise exception 'knowledge_busy' using errcode='55P03'; end if;
        update private.knowledge_jobs a set state='processing',lease=run,expires_at=clock_timestamp()+interval '3 minutes' where a.id=job;
        update public.knowledge_sources s set status='processing' where s.id=k.id;
        select w.url into website_url from public.websites w where w.id=k.website_id and w.organization_id=k.organization_id;
        return jsonb_build_object('tenant',k.organization_id,'site',k.website_id,'bot',k.chatbot_id,'actor',j.actor,'source',k.id,
            'type',k.source_type,'title',k.title,'location',k.location,'text',k.manual_text,'path',k.storage_key,'websiteUrl',website_url,
            'signatures',coalesce((select jsonb_agg(d.index_signature order by d.index_signature) from public.documents d
                where d.organization_id=k.organization_id and d.knowledge_source_id=k.id),'[]'::jsonb));
    end if;
    if j.state<>'processing' or j.lease is distinct from run or j.expires_at<=clock_timestamp() then
        raise exception 'knowledge_busy' using errcode='55P03';
    end if;
    if operation='check' then return '{}'::jsonb; end if;
    if operation <> 'commit' then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    select w.url into website_url from public.websites w where w.id=k.website_id and w.organization_id=k.organization_id;
    if k.source_type in ('url','sitemap') and website_url is distinct from payload->>'websiteUrl' then
        raise exception 'knowledge_website_changed' using errcode='55P03';
    end if;
    if coalesce(payload->>'reuse','false') <> 'true' then
        if jsonb_typeof(payload->'documents') is distinct from 'array' or jsonb_array_length(payload->'documents') not between 1 and 12 then
            raise exception 'knowledge_invalid' using errcode='22023';
        end if;
        delete from public.documents d where d.organization_id=k.organization_id and d.knowledge_source_id=k.id;
        for doc in select value from jsonb_array_elements(payload->'documents') loop
            insert into public.documents(organization_id,knowledge_source_id,title,content_hash,source_url,embedding_model,index_signature)
            values(k.organization_id,k.id,doc->>'title',doc->>'hash',doc->>'url',payload->>'model',doc->>'signature')
            returning id into doc_id;
            for row_data in select value from jsonb_array_elements(doc->'chunks') loop
                insert into public.document_chunks(organization_id,document_id,content,embedding,chunk_index)
                values(k.organization_id,doc_id,row_data->>'text',(row_data->>'vector')::extensions.vector(1536),(row_data->>'index')::integer);
            end loop;
        end loop;
    end if;
    update private.knowledge_jobs a set state='ready' where a.id=job;
    update public.knowledge_sources s set status='ready',failure=null,indexed_website_url=website_url where s.id=k.id;
    return '{}'::jsonb;
end;
$$;

create function public.knowledge_cleanup(operation text, item text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
    if operation='list' then
        return coalesce((select jsonb_agg(t.path) from (select q.path from private.knowledge_storage_cleanup q where q.created_at < clock_timestamp() - interval '1 minute' order by q.created_at limit 20) t),'[]'::jsonb);
    elsif operation='ack' then
        delete from private.knowledge_storage_cleanup q where q.path=item and q.created_at < clock_timestamp() - interval '1 minute';
        return '{}'::jsonb;
    end if;
    raise exception 'knowledge_invalid' using errcode='22023';
end;
$$;

-- Retrieval and embedding can only be initiated for a real, open internal test owned by the actor.
create function private.knowledge_thread(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid) returns boolean
language sql stable security definer set search_path='' as $$
    select exists(select 1 from public.chatbots b join public.conversations c
        on c.organization_id=b.organization_id and c.chatbot_id=b.id
        where b.organization_id=tenant and b.website_id=site and b.id=bot and b.status<>'paused'
          and c.id=thread and c.internal_user_id=actor and c.status='open')
$$;
revoke all on function private.knowledge_thread(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;

create function public.knowledge_search(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid,
    query_vector text, embedding_model text, threshold double precision) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v extensions.vector(1536);
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if not private.knowledge_thread(tenant,site,actor,bot,thread) then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    if query_vector is null then
        return to_jsonb(exists(select 1 from public.knowledge_sources s join public.documents d
            on d.organization_id=s.organization_id and d.knowledge_source_id=s.id where s.organization_id=tenant
            and s.website_id=site and s.chatbot_id=bot and s.status='ready' and d.embedding_model=knowledge_search.embedding_model
            and (s.source_type not in ('url','sitemap') or s.indexed_website_url=(select w.url from public.websites w where w.organization_id=tenant and w.id=site))));
    end if;
    if threshold is null or threshold not between 0.3 and 1 then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    v := query_vector::extensions.vector(1536);
    -- Materialize the strict scope first. Rank only chunks belonging to this bot and model.
    return coalesce((
        with scoped as materialized (
            select c.id,left(c.content,1000) as text,d.title,d.source_url as url,
                c.embedding operator(extensions.<=>) v as distance
            from public.knowledge_sources s join public.documents d on d.organization_id=s.organization_id and d.knowledge_source_id=s.id
            join public.document_chunks c on c.organization_id=d.organization_id and c.document_id=d.id
            where s.organization_id=tenant and s.website_id=site and s.chatbot_id=bot
              and s.status='ready' and d.embedding_model=knowledge_search.embedding_model and c.embedding is not null
              and (s.source_type not in ('url','sitemap') or s.indexed_website_url=(select w.url from public.websites w where w.organization_id=tenant and w.id=site))
        ), dedup as (
            select distinct on (q.text) q.* from scoped q where q.distance <= 1-threshold order by q.text,q.distance,q.id
        )
        select jsonb_agg(jsonb_build_object('text',m.text,'title',m.title,'url',m.url,'score',1-m.distance) order by m.distance,m.id)
        from (select * from dedup order by distance,id limit 3) m
    ),'[]'::jsonb);
end;
$$;

alter table private.chat_test_turns add column operation text not null default 'chat'
    check(operation in ('chat','embedding','context'));

create function public.knowledge_reserve(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid, job uuid,run uuid,
    amount integer, project_limit integer, mode text) returns uuid
language plpgsql security definer set search_path='' as $$
declare
    mark uuid; daily integer; j private.knowledge_jobs%rowtype; boundary timestamptz; moment timestamptz;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if amount is null or amount not between 1 and 250000 or project_limit is null or project_limit not between 1 and 10000000
       or mode is null or mode not in ('embedding','context') then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    if thread is null then
        select a.* into j from private.knowledge_jobs a where a.id=job and a.organization_id=tenant and a.website_id=site
            and a.actor=actor and a.lease=run and a.state='processing' and a.expires_at > clock_timestamp()
            and exists(select 1 from public.knowledge_sources s where s.id=a.source_id and s.chatbot_id=bot and s.job_id=job)
            for update;
        if not found or mode <> 'embedding' then raise exception 'knowledge_busy' using errcode='55P03'; end if;
    elsif not private.knowledge_thread(tenant,site,actor,bot,thread) then
        raise exception 'knowledge_not_found' using errcode='P0002';
    end if;
    select (b.configuration->'internalChat'->>'dailyTokens')::integer into daily from public.chatbots b
    where b.organization_id=tenant and b.website_id=site and b.id=bot and b.status<>'paused';
    if daily is null then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    moment := clock_timestamp();
    boundary := date_trunc('day',moment,'UTC');
    if (select coalesce(sum(t.reserved_tokens),0) from private.chat_test_turns t where t.chatbot_id=bot and t.created_at>=boundary)+amount>daily
       or (select coalesce(sum(t.reserved_tokens),0) from private.chat_test_turns t where t.created_at>=boundary)+amount>project_limit
       or (mode='embedding' and (select count(*) from private.chat_test_turns t where t.chatbot_id=bot and t.operation='embedding'
          and t.created_at>moment-interval '1 minute')>=12) then
        raise exception 'knowledge_budget_exhausted' using errcode='54000';
    end if;
    -- Non-chat rows share the existing durable budget ledger without affecting conversation leases.
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,status,reserved_tokens,operation)
    values(tenant,bot,'00000000-0000-0000-0000-000000000000',case when mode='context' then 'completed' else 'pending' end,amount,mode)
    returning id into mark;
    return mark;
end;
$$;

create function public.knowledge_embed_finish(mark uuid,usage jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare charge private.chat_test_turns%rowtype;
begin
    update private.chat_test_turns t set status=case when usage ? 'inputTokens' then 'completed' else 'failed' end
    where t.id=mark and t.operation='embedding' and t.status='pending' returning t.* into charge;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    -- Deleted parents do not undo reservations or generate orphan usage logs.
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
    select charge.organization_id,'internal_embedding',coalesce((usage->>'inputTokens')::bigint,0),
        coalesce(usage,'{}'::jsonb)||jsonb_build_object('chatbotId',charge.chatbot_id,'reservedTokens',charge.reserved_tokens,'status',charge.status)
    where exists(select 1 from public.organizations o where o.id=charge.organization_id);
end;
$$;

revoke all on function public.knowledge_dimensions(), public.knowledge_manage(uuid,uuid,uuid,text,uuid,jsonb),
    public.knowledge_work(uuid,uuid,text,jsonb),public.knowledge_cleanup(text,text),
    public.knowledge_search(uuid,uuid,uuid,uuid,uuid,text,text,double precision),
    public.knowledge_reserve(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text),
    public.knowledge_embed_finish(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.knowledge_dimensions(), public.knowledge_manage(uuid,uuid,uuid,text,uuid,jsonb),
    public.knowledge_work(uuid,uuid,text,jsonb),public.knowledge_cleanup(text,text),
    public.knowledge_search(uuid,uuid,uuid,uuid,uuid,text,text,double precision),
    public.knowledge_reserve(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text),
    public.knowledge_embed_finish(uuid,jsonb) to service_role;

-- The chat budget already sums all ledger rows. Keep chat RPM separate from embedding RPM.
create or replace function public.chat_test_begin(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    message text, output_limit integer, project_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    settings jsonb; business text; prior jsonb; turn uuid; reserved integer;
    daily_tokens integer; rpm integer; now_at timestamptz; day_start timestamptz;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if length(trim(coalesce(message,''))) not between 1 and 2000
       or output_limit is null or output_limit not between 1 and 2048
       or project_limit is null or project_limit not between 1 and 10000000 then
        raise exception 'chat_test_invalid' using errcode = '22023';
    end if;

    -- Serialize check+reserve across application replicas. The lock is released
    -- before streaming. Lock ordering matches the thread close path.
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    perform pg_advisory_xact_lock(hashtextextended(thread::text,0));
    now_at := clock_timestamp();
    day_start := date_trunc('day', now_at, 'UTC');
    select b.configuration->'internalChat', w.name into settings,business
    from public.chatbots b join public.websites w on w.organization_id=b.organization_id and w.id=b.website_id
    where b.id=bot and b.organization_id=tenant and b.website_id=site and b.status <> 'paused';
    if settings is null then raise exception 'chat_test_not_found' using errcode = 'P0002'; end if;
    if not exists(select 1 from public.conversations c where c.organization_id=tenant and c.chatbot_id=bot
                  and c.id=thread and c.internal_user_id=actor and c.status='open') then
        raise exception 'chat_test_not_found' using errcode = 'P0002';
    end if;
    daily_tokens := (settings->>'dailyTokens')::integer;
    rpm := (settings->>'requestsPerMinute')::integer;
    if daily_tokens is null or rpm is null then raise exception 'chat_test_invalid' using errcode = '22023'; end if;
    if exists(select 1 from private.chat_test_turns t where t.conversation_id=thread and t.status='pending'
        and t.created_at > now_at - interval '90 seconds') then
        raise exception 'chat_test_in_progress' using errcode = '55P03';
    end if;
    if (select count(*) from public.messages m where m.organization_id=tenant and m.conversation_id=thread) >= 79
       or (select count(*) from private.chat_test_turns t where t.chatbot_id=bot and t.operation='chat' and t.created_at > now_at - interval '1 minute') >= rpm then
        raise exception 'chat_test_rate_or_size' using errcode = '54000';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('role', h.role, 'content', h.content) order by h.created_at,h.id),'[]'::jsonb)
    into prior from (
        select m.id,m.role,left(m.content,2000) as content,m.created_at from public.messages m
        where m.organization_id=tenant and m.conversation_id=thread and m.role in ('user','assistant')
        order by m.created_at desc,m.id desc limit 10
    ) h;
    -- Byte-based admission estimate, including overhead and one possible retry.
    reserved := 2 * (2048 + octet_length(settings::text) + octet_length(business)
        + octet_length(prior::text) + octet_length(message) + output_limit);
    if (select coalesce(sum(t.reserved_tokens),0) from private.chat_test_turns t
          where t.chatbot_id=bot and t.created_at >= day_start) + reserved > daily_tokens
       or (select coalesce(sum(t.reserved_tokens),0) from private.chat_test_turns t
          where t.created_at >= day_start) + reserved > project_limit then
        raise exception 'chat_test_budget_exhausted' using errcode = '54000';
    end if;

    insert into private.chat_test_turns (organization_id,chatbot_id,conversation_id,reserved_tokens)
    values (tenant,bot,thread,reserved) returning id into turn;
    insert into public.messages (organization_id,conversation_id,role,content) values (tenant,thread,'user',message);
    return jsonb_build_object('turn',turn,'business',business,'settings',settings,'history',prior);
end;
$$;

create or replace function public.chat_test_finish(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    turn uuid, result text, answer text, usage jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare reserved integer;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if not exists(select 1 from public.chatbots b join public.conversations c
      on c.organization_id=b.organization_id and c.chatbot_id=b.id where b.organization_id=tenant
      and b.website_id=site and b.id=bot and c.id=thread and c.internal_user_id=actor) then
        raise exception 'chat_test_not_found' using errcode = 'P0002';
    end if;
    if result not in ('completed','failed','cancelled','timeout') or result is null
       or (result='completed' and length(trim(coalesce(answer,''))) not between 1 and 16000) then
        raise exception 'chat_test_invalid' using errcode = '22023';
    end if;
    update private.chat_test_turns t set status=result
    where t.id=turn and t.organization_id=tenant and t.chatbot_id=bot and t.conversation_id=thread
        and t.status='pending' returning t.reserved_tokens into reserved;
    if not found then raise exception 'chat_test_not_found' using errcode = 'P0002'; end if;
    if result='completed' then
        insert into public.messages(organization_id,conversation_id,role,content,citations)
          values(tenant,thread,'assistant',answer,coalesce(usage->'citations','[]'::jsonb));
    end if;
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
    values (tenant,'internal_chat',coalesce((usage->>'inputTokens')::bigint+(usage->>'outputTokens')::bigint,0),
            (coalesce(usage,'{}'::jsonb) - 'citations') || jsonb_build_object('chatbotId',bot,'status',result,'reservedTokens',reserved));
end;
$$;

