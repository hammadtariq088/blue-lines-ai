-- Feature-gated development widget. No privileges are granted to browser database roles.
alter table public.chatbots add column widget_public_id uuid not null default gen_random_uuid();
create unique index chatbot_widget_public_id on public.chatbots(widget_public_id);

create or replace function private.builder_summary(b public.chatbots) returns jsonb
language sql stable set search_path='' as $$
    select jsonb_build_object('id',(b).id,'name',(b).name,'status',(b).status,'revision',(b).builder_revision,
        'publishedAt',(b).published_at,'publicId',(b).widget_public_id,'hasUnpublishedChanges',
        (b).draft_widget is distinct from (b).published_widget or (b).draft_ai is distinct from (b).published_ai)
$$;

create table private.widget_sessions (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null, website_id uuid not null, chatbot_id uuid not null,
    origin text not null, live boolean not null, published_at timestamptz not null,
    expires_at timestamptz not null default (now()+interval '15 minutes'),
    unique(organization_id,id),
    foreign key(organization_id,website_id,chatbot_id)
        references public.chatbots(organization_id,website_id,id) on delete cascade
);
create index widget_sessions_expiry on private.widget_sessions(expires_at);

create table private.widget_messages (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null, session_id uuid not null, role text not null check(role in ('user','assistant')),
    content text not null check(length(content) between 1 and 16000),
    citations jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default clock_timestamp(),
    foreign key(organization_id,session_id) references private.widget_sessions(organization_id,id) on delete cascade
);
create index widget_messages_history on private.widget_messages(organization_id,session_id,created_at,id);

create table private.widget_limits (
    bucket timestamptz not null, subject text not null, hits integer not null,
    primary key(bucket,subject)
);
alter table private.widget_sessions enable row level security;
alter table private.widget_messages enable row level security;
alter table private.widget_limits enable row level security;
revoke all on private.widget_sessions,private.widget_messages,private.widget_limits from public,anon,authenticated;

create function private.widget_charge(subject_id text, time_bucket timestamptz, cap integer) returns void
language plpgsql set search_path='' as $$
declare hits_now integer;
begin
    insert into private.widget_limits as r(bucket,subject,hits) values(time_bucket,subject_id,1)
    on conflict(bucket,subject) do update set hits=r.hits+1 where r.hits<cap returning hits into hits_now;
    if hits_now is null then raise exception 'widget_rate' using errcode='54000'; end if;
end;
$$;

-- This helper is internal to SECURITY DEFINER functions. It exposes no public SQL grant.
create function private.widget_scope(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean) returns public.chatbots
language plpgsql stable set search_path='' as $$
declare b public.chatbots%rowtype;
begin
    select cb.* into b from private.widget_sessions s
    join public.chatbots cb on cb.id=s.chatbot_id and cb.organization_id=s.organization_id and cb.website_id=s.website_id
    where s.id=sid and s.organization_id=tenant and s.website_id=site and s.chatbot_id=bot and s.origin=request_origin
      and s.live=uses_live and s.expires_at>now() and cb.published_at=s.published_at and cb.status='active';
    if not found then raise exception 'widget_scope' using errcode='P0002'; end if;
    return b;
end;
$$;

create function public.widget_open(public_id uuid,request_origin text,host text,fingerprint text,uses_live boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; sid uuid; moment timestamptz := clock_timestamp();
begin
    select cb.* into b from public.chatbots cb where cb.widget_public_id=public_id and cb.status='active'
        and cb.published_at is not null and cb.published_ai is not null and (cb.published_widget->'domains') ? host;
    if not found then raise exception 'widget_scope' using errcode='P0002'; end if;
    if fingerprint !~ '^[a-f0-9]{64}$' or fingerprint is null or request_origin is null or host is null or length(request_origin)>360 or
        request_origin !~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'
        or split_part(split_part(request_origin,'://',2),':',1)<>host or uses_live is null then
        raise exception 'widget_invalid' using errcode='22023';
    end if;
    perform private.widget_charge('open-ip:'||fingerprint,date_trunc('minute',moment),6);
    perform private.widget_charge('open-bot:'||b.id::text,date_trunc('minute',moment),24);
    perform private.widget_charge('open-day:'||fingerprint,date_trunc('day',moment,'UTC'),60);
    insert into private.widget_sessions(organization_id,website_id,chatbot_id,origin,live,published_at)
        values(b.organization_id,b.website_id,b.id,request_origin,uses_live,b.published_at) returning id into sid;
    return jsonb_build_object('session',sid,'tenant',b.organization_id,'site',b.website_id,'bot',b.id,
        'publicId',b.widget_public_id,'origin',request_origin,'live',uses_live,'widget',b.published_widget);
end;
$$;

create function public.widget_session(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,action text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype;
begin
    b := private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    if action='close' then
        perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
        delete from private.widget_sessions s where s.id=sid and s.organization_id=tenant;
        return '{}'::jsonb;
    end if;
    if action is distinct from 'history' then raise exception 'widget_invalid' using errcode='22023'; end if;
    return jsonb_build_object('widget',b.published_widget,'publicId',b.widget_public_id,'messages',
       coalesce((select jsonb_agg(jsonb_build_object('role',m.role,'content',m.content,'citations',m.citations) order by m.created_at,m.id)
         from private.widget_messages m where m.organization_id=tenant and m.session_id=sid),'[]'::jsonb));
end;
$$;

create function public.widget_begin(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    fingerprint text,message text,output_limit integer,project_limit integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; settings jsonb; prior jsonb; business text;
    held integer; moment timestamptz; boundary timestamptz; mark uuid;
begin
    if length(trim(coalesce(message,''))) not between 1 and 2000
       or output_limit is null or output_limit not between 1 and 2048 or project_limit is null or project_limit not between 1 and 10000000
       or fingerprint is null or fingerprint !~ '^[a-f0-9]{64}$' then raise exception 'widget_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
    b := private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    moment := clock_timestamp();
    boundary := date_trunc('day',moment,'UTC');
    perform private.widget_charge('message-ip:'||fingerprint,date_trunc('minute',moment),8);
    if exists(select 1 from private.chat_test_turns t where t.conversation_id=sid and t.status='pending'
              and t.created_at > moment-interval '90 seconds') then raise exception 'widget_busy' using errcode='55P03'; end if;
    if (select count(*) from private.widget_messages m where m.organization_id=tenant and m.session_id=sid)>=59
      or (select count(*) from private.chat_test_turns t where t.chatbot_id=bot and t.operation='chat'
          and t.created_at>moment-interval '1 minute') >= (b.published_ai->>'requestsPerMinute')::integer then
        raise exception 'widget_rate' using errcode='54000';
    end if;
    settings := private.builder_engine_settings(b.published_widget,b.published_ai);
    select w.name into business from public.websites w where w.id=site and w.organization_id=tenant;
    select coalesce(jsonb_agg(jsonb_build_object('role',q.role,'content',q.content) order by q.created_at,q.id),'[]'::jsonb)
    into prior from (select m.id,m.created_at,m.role,left(m.content,2000) as content
        from private.widget_messages m where m.session_id=sid and m.organization_id=tenant order by m.created_at desc,m.id desc limit 10) q;
    held := 2 * (2048 + octet_length(settings::text)+octet_length(business)+octet_length(prior::text)+octet_length(message)+output_limit);
    if (select coalesce(sum(t.reserved_tokens),0) from private.chat_test_turns t where t.chatbot_id=bot and t.created_at>=boundary)+held
            > (b.published_ai->>'dailyTokens')::integer
       or (select coalesce(sum(t.reserved_tokens),0) from private.chat_test_turns t where t.created_at>=boundary)+held>project_limit then
        raise exception 'widget_budget' using errcode='54000';
    end if;
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,reserved_tokens)
        values(tenant,bot,sid,held) returning id into mark;
    insert into private.widget_messages(organization_id,session_id,role,content) values(tenant,sid,'user',message);
    return jsonb_build_object('turn',mark,'settings',settings,'business',business,'history',prior);
end;
$$;

create function public.widget_finish(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    turn uuid,result text,answer text,usage jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare held integer;
begin
    if result is null or result not in ('completed','failed','cancelled','timeout') or
        (result='completed' and length(trim(coalesce(answer,''))) not between 1 and 16000) then raise exception 'widget_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
    perform private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    update private.chat_test_turns t set status=result where t.id=turn and t.organization_id=tenant
        and t.chatbot_id=bot and t.conversation_id=sid and t.operation='chat' and t.status='pending' returning t.reserved_tokens into held;
    if not found then raise exception 'widget_scope' using errcode='P0002'; end if;
    if result='completed' then
        insert into private.widget_messages(organization_id,session_id,role,content,citations)
            values(tenant,sid,'assistant',answer,coalesce(usage->'citations','[]'::jsonb));
    end if;
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
        values(tenant,'development_widget',coalesce((usage->>'inputTokens')::bigint+(usage->>'outputTokens')::bigint,0),
            (coalesce(usage,'{}'::jsonb)-'citations')||jsonb_build_object('chatbotId',bot,'status',result,'reservedTokens',held,'live',uses_live));
end;
$$;

-- Match published references only. Draft selection is reserved for dashboard tests.
create function public.widget_search(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    query_vector text,embedding_model text,threshold double precision) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; v extensions.vector(1536);
begin
    b := private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    if not uses_live or threshold is null or threshold not between 0.3 and 1 then raise exception 'widget_invalid' using errcode='22023'; end if;
    if query_vector is not null then v := query_vector::extensions.vector(1536); end if;
    return (
      with scoped as materialized (
        select c.id,left(c.content,1000) as text,d.title,d.source_url as url,
            case when v is not null then c.embedding operator(extensions.<=>) v end as distance
        from public.knowledge_sources s join public.documents d on d.organization_id=s.organization_id and d.knowledge_source_id=s.id
        join public.document_chunks c on c.organization_id=d.organization_id and c.document_id=d.id
        where s.organization_id=tenant and s.website_id=site and s.chatbot_id=bot and s.status='ready'
          and (b.published_ai->'knowledgeSourceIds') ? s.id::text
          and d.embedding_model=widget_search.embedding_model and c.embedding is not null
          and (s.source_type not in ('url','sitemap') or s.indexed_website_url=(select w.url from public.websites w where w.organization_id=tenant and w.id=site))
      ), dedup as (
        select distinct on (q.text) q.* from scoped q where q.distance <= 1-threshold order by q.text,q.distance,q.id
      )
      select case when v is null then to_jsonb(exists(select 1 from scoped))
        else coalesce((select jsonb_agg(jsonb_build_object('text',m.text,'title',m.title,'url',m.url,'score',1-m.distance) order by m.distance,m.id)
            from (select * from dedup order by distance,id limit 3) m),'[]'::jsonb) end
    );
end;
$$;

create function public.widget_reserve(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    turn uuid,amount integer,project_limit integer,mode text) returns uuid
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; boundary timestamptz; mark uuid;
begin
    if not uses_live or amount is null or amount not between 1 and 250000 or
        project_limit is null or project_limit not between 1 and 10000000 or mode is null or mode not in ('embedding','context') then
        raise exception 'widget_invalid' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    b := private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    if not exists(select 1 from private.chat_test_turns t where t.id=turn and t.organization_id=tenant
        and t.chatbot_id=bot and t.conversation_id=sid and t.operation='chat' and t.status='pending') then
        raise exception 'widget_scope' using errcode='P0002';
    end if;
    boundary := date_trunc('day',clock_timestamp(),'UTC');
    if (select coalesce(sum(t.reserved_tokens),0) from private.chat_test_turns t where t.chatbot_id=bot and t.created_at>=boundary)+amount
            > (b.published_ai->>'dailyTokens')::integer
       or (select coalesce(sum(t.reserved_tokens),0) from private.chat_test_turns t where t.created_at>=boundary)+amount>project_limit
       or (mode='embedding' and (select count(*) from private.chat_test_turns t where t.chatbot_id=bot
          and t.operation='embedding' and t.created_at>clock_timestamp()-interval '1 minute')>=12) then
        raise exception 'widget_budget' using errcode='54000';
    end if;
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,status,reserved_tokens,operation)
        values(tenant,bot,'00000000-0000-0000-0000-000000000000',case when mode='context' then 'completed' else 'pending' end,amount,mode)
        returning id into mark;
    return mark;
end;
$$;

-- Explicit bounded cleanup for disposable development data.
create function public.widget_prune() returns void
language plpgsql security definer set search_path='' as $$
begin
    delete from private.widget_sessions s where s.id in
        (select x.id from private.widget_sessions x where x.expires_at<now() order by x.expires_at limit 100);
    delete from private.widget_limits r where (r.bucket,r.subject) in
        (select x.bucket,x.subject from private.widget_limits x where x.bucket<now()-interval '2 days' order by x.bucket limit 1000);
end;
$$;

revoke all on function private.widget_scope(uuid,uuid,uuid,uuid,text,boolean),private.widget_charge(text,timestamptz,integer)
    from public,anon,authenticated;
revoke all on function public.widget_open(uuid,text,text,text,boolean),public.widget_session(uuid,uuid,uuid,uuid,text,boolean,text),
    public.widget_begin(uuid,uuid,uuid,uuid,text,boolean,text,text,integer,integer), public.widget_finish(uuid,uuid,uuid,uuid,text,boolean,uuid,text,text,jsonb),
    public.widget_search(uuid,uuid,uuid,uuid,text,boolean,text,text,double precision),
    public.widget_reserve(uuid,uuid,uuid,uuid,text,boolean,uuid,integer,integer,text),public.widget_prune()
    from public,anon,authenticated;
grant execute on function public.widget_open(uuid,text,text,text,boolean),public.widget_session(uuid,uuid,uuid,uuid,text,boolean,text),
    public.widget_begin(uuid,uuid,uuid,uuid,text,boolean,text,text,integer,integer), public.widget_finish(uuid,uuid,uuid,uuid,text,boolean,uuid,text,text,jsonb),
    public.widget_search(uuid,uuid,uuid,uuid,text,boolean,text,text,double precision),
    public.widget_reserve(uuid,uuid,uuid,uuid,text,boolean,uuid,integer,integer,text),public.widget_prune() to service_role;
