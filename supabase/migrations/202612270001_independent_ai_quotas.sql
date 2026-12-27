-- One operator-controlled price schedule for all replicas. Configure before enabling paid traffic.
create table private.ai_policy (
    singleton boolean primary key default true check (singleton),
    input_rate numeric not null check (input_rate between 0.000001 and 100000),
    output_rate numeric not null check (output_rate between 0.000001 and 100000),
    embedding_rate numeric not null check (embedding_rate between 0.000001 and 100000),
    emergency_monthly_usd numeric not null check (emergency_monthly_usd between 0.01 and 100000000),
    default_monthly_usd numeric not null check (default_monthly_usd between 0.01 and 1000000),
    default_knowledge_tokens integer not null check (default_knowledge_tokens between 1000 and 10000000),
    default_catalog_tokens integer not null check (default_catalog_tokens between 1000 and 10000000)
);
alter table private.ai_policy enable row level security;
revoke all on private.ai_policy from public,anon,authenticated,service_role;

alter table private.chat_test_turns
    add column category text check (category in ('chat','knowledge','catalog')),
    add column input_rate numeric,
    add column output_rate numeric,
    add column reserved_usd numeric check (reserved_usd>=0),
    add column reconciliation_reference text,
    add column reconciled_at timestamptz,
    add column stale_at timestamptz;

-- Historical embedding rows have no reliable source identifier. Keep them separate in
-- reports and conservatively include them in chat admission for the original window.
create view private.ai_charges as
select t.*, coalesce(t.category,case when t.operation='embedding' then 'legacy' else 'chat' end) as bucket,
    coalesce(t.actual_tokens,t.reserved_tokens) as accounted,
    coalesce(t.estimated_usd,t.reserved_usd,
        coalesce(t.actual_tokens,t.reserved_tokens)*greatest(p.input_rate,p.output_rate,p.embedding_rate)/1000000) as charged_usd
from private.chat_test_turns t left join private.ai_policy p on true;
revoke all on private.ai_charges from public,anon,authenticated,service_role;

create function private.ai_daily(tenant uuid, bot uuid, bucket_name text, daily integer, boundary timestamptz)
returns jsonb language sql stable set search_path='' as $$
    select private.ai_quota_scope(daily,coalesce(sum(t.accounted),0)::bigint,
        coalesce(sum(t.reserved_tokens) filter(where t.status='pending'),0)::bigint,
        coalesce(sum(t.actual_tokens),0)::bigint,coalesce(sum(t.estimated_usd),0))
        || jsonb_build_object('unknown',coalesce(sum(t.reserved_tokens) filter(where t.status<>'pending' and t.actual_tokens is null),0))
    from private.ai_charges t where t.organization_id=tenant and t.chatbot_id=bot
      and (t.bucket=bucket_name or (bucket_name='chat' and t.bucket='legacy'))
      and (t.created_at>=boundary or (t.actual_tokens is null and t.stale_at>=boundary) or t.status='pending');
$$;

create function private.ai_hold(tenant uuid, bot uuid, thread uuid, kind text, bucket_name text,
    settings jsonb, amount integer, parent uuid default null) returns uuid
language plpgsql set search_path='' as $$
declare
    p private.ai_policy; mark uuid; daily integer; monthly numeric; cost numeric; rate_in numeric; rate_out numeric;
    bot_spend numeric; global_spend numeric; balance jsonb; reason text; reset_at timestamptz;
    moment timestamptz; day_start timestamptz; month_start timestamptz;
begin
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    select * into p from private.ai_policy;
    if not found then raise exception 'ai_policy_missing' using errcode='54000'; end if;
    moment := clock_timestamp();
    day_start := date_trunc('day',moment,'UTC');
    month_start := date_trunc('month',moment,'UTC');
    daily := case bucket_name
        when 'knowledge' then coalesce((settings->>'knowledgeDailyTokens')::integer,p.default_knowledge_tokens)
        when 'catalog' then coalesce((settings->>'catalogDailyTokens')::integer,p.default_catalog_tokens)
        else (settings->>'dailyTokens')::integer end;
    monthly := coalesce((settings->>'monthlyUsd')::numeric,p.default_monthly_usd);
    if daily is null or daily<=0 or monthly<=0 then raise exception 'ai_policy_missing' using errcode='54000'; end if;
    rate_in := case when kind='embedding' then p.embedding_rate else p.input_rate end;
    rate_out := case when kind='chat' then p.output_rate else rate_in end;
    cost := amount*greatest(rate_in,rate_out)/1000000;
    balance := private.ai_daily(tenant,bot,bucket_name,daily,day_start);
    select coalesce(sum(t.charged_usd) filter(where t.organization_id=tenant and t.chatbot_id=bot),0),
           coalesce(sum(t.charged_usd),0)
    into bot_spend,global_spend from private.ai_charges t where t.created_at>=month_start or (t.actual_tokens is null and t.stale_at>=month_start) or t.status='pending';
    if global_spend+cost>p.emergency_monthly_usd then
        reason := 'ai_emergency_monthly_usd';
        if cost<=p.emergency_monthly_usd then reset_at := (month_start at time zone 'UTC'+interval '1 month') at time zone 'UTC'; end if;
    elsif bot_spend+cost>monthly then
        reason := 'ai_chatbot_monthly_usd';
        if cost<=monthly then reset_at := (month_start at time zone 'UTC'+interval '1 month') at time zone 'UTC'; end if;
    elsif (balance->>'accounted')::bigint+amount>daily then
        reason := 'ai_'||bucket_name||'_daily_tokens';
        if amount<=daily then reset_at := day_start+interval '24 hours'; end if;
    elsif kind='embedding' then
        select t.created_at+interval '1 minute' into reset_at from private.chat_test_turns t
        where t.organization_id=tenant and t.chatbot_id=bot and t.operation='embedding'
          and t.created_at>moment-interval '1 minute' order by t.created_at desc offset 11 limit 1;
        if found then reason := 'knowledge_embedding_rate_exhausted'; end if;
    end if;
    if reason is not null then
        raise exception using errcode='54000',message=reason,detail=jsonb_build_object(
            'retryAt',to_char(reset_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'requestedTokens',amount,'requestedUsd',cost)::text;
    end if;
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,operation,category,
        reserved_tokens,parent_turn_id,input_rate,output_rate,reserved_usd,created_at)
    values(tenant,bot,thread,kind,bucket_name,amount,parent,rate_in,rate_out,cost,moment) returning id into mark;
    return mark;
end;
$$;

create or replace function public.chat_test_usage(tenant uuid, site uuid, actor uuid, bot uuid, project_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare settings jsonb; p private.ai_policy; moment timestamptz := clock_timestamp();
    boundary timestamptz := date_trunc('day',moment,'UTC'); monthly numeric; spend numeric;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    select b.configuration->'internalChat' into settings from public.chatbots b
    where b.organization_id=tenant and b.website_id=site and b.id=bot;
    if settings->>'dailyTokens' is null then raise exception 'chat_test_not_found' using errcode='P0002'; end if;
    select * into p from private.ai_policy;
    if not found then raise exception 'ai_policy_missing' using errcode='54000'; end if;
    monthly := coalesce((settings->>'monthlyUsd')::numeric,p.default_monthly_usd);
    select coalesce(sum(t.charged_usd),0) into spend from private.ai_charges t
    where t.organization_id=tenant and t.chatbot_id=bot and (t.created_at>=date_trunc('month',moment,'UTC') or (t.actual_tokens is null and t.stale_at>=date_trunc('month',moment,'UTC')) or t.status='pending');
    return jsonb_build_object(
        'resetAt',to_char((boundary at time zone 'UTC')+interval '24 hours','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'monthlyResetAt',to_char(date_trunc('month',moment at time zone 'UTC')+interval '1 month','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'monthlyUsd',monthly,'accountedUsd',spend,
        'chatbot',private.ai_daily(tenant,bot,'chat',(settings->>'dailyTokens')::integer,boundary),
        'knowledge',private.ai_daily(tenant,bot,'knowledge',coalesce((settings->>'knowledgeDailyTokens')::integer,p.default_knowledge_tokens),boundary),
        'catalog',private.ai_daily(tenant,bot,'catalog',coalesce((settings->>'catalogDailyTokens')::integer,p.default_catalog_tokens),boundary));
end;
$$;

revoke all on function private.ai_daily(uuid,uuid,text,integer,timestamptz),
    private.ai_hold(uuid,uuid,uuid,text,text,jsonb,integer,uuid) from public,anon,authenticated,service_role;

-- Use the prices captured at admission, even if the operator has since changed the schedule.
create function private.ai_settled_usd(t private.chat_test_turns, usage jsonb, verified bigint)
returns numeric language sql immutable set search_path='' as $$
    select case when verified is not null then coalesce(
        ((usage->>'inputTokens')::numeric*t.input_rate +
         (verified-(usage->>'inputTokens')::numeric)*t.output_rate)/1000000,private.ai_usage_cost(usage)) end;
$$;
revoke all on function private.ai_settled_usd(private.chat_test_turns,jsonb,bigint) from public,anon,authenticated,service_role;

create or replace function private.ai_finish_context(turn uuid, terminal_status text, actual bigint)
returns void language sql set search_path='' as $$
    update private.chat_test_turns t set status=terminal_status,
        actual_tokens=case when actual is not null then 0 end,
        estimated_usd=case when actual is not null then 0 end
    where t.parent_turn_id=turn and exists(select 1 from private.chat_test_turns p
        where p.id=turn and p.organization_id=t.organization_id and p.chatbot_id=t.chatbot_id)
        and t.operation='context' and (t.status='pending' or (actual is not null and t.actual_tokens is null));
$$;

-- Operator-only recovery. Stale reservations keep their full charge. Reconcile only with
-- independently verified usage for the entire request, including all possible attempts.
create function private.ai_mark_stale() returns bigint
language plpgsql set search_path='' as $$
declare affected bigint;
begin
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    update private.chat_test_turns t set status='timeout',stale_at=clock_timestamp()
    where t.status='pending' and t.created_at<clock_timestamp()-interval '1 hour'
      and (t.parent_turn_id is null or exists(select 1 from private.chat_test_turns p
            where p.id=t.parent_turn_id and p.organization_id=t.organization_id and p.chatbot_id=t.chatbot_id
              and p.created_at<clock_timestamp()-interval '1 hour'));
    get diagnostics affected = row_count;
    return affected;
end;
$$;

create function private.ai_reconcile(tenant uuid, bot uuid, mark uuid, usage jsonb, reference text)
returns void language plpgsql set search_path='' as $$
declare charge private.chat_test_turns; verified bigint;
begin
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    select * into charge from private.chat_test_turns t where t.organization_id=tenant and t.chatbot_id=bot
        and t.id=mark and t.operation in ('chat','embedding') and t.status<>'pending' and t.actual_tokens is null for update;
    if not found then raise exception 'ai_reconciliation_unavailable' using errcode='P0002'; end if;
    verified := private.ai_usage_tokens(usage,charge.operation='embedding');
    if verified is null or reference is null or reference !~ '^[A-Za-z0-9._:-]{1,120}$'
        or private.ai_settled_usd(charge,usage,verified) is null then
        raise exception 'ai_reconciliation_invalid' using errcode='22023';
    end if;
    update private.chat_test_turns t set actual_tokens=verified,estimated_usd=private.ai_settled_usd(charge,usage,verified),
        reconciliation_reference=reference,reconciled_at=clock_timestamp()
    where t.organization_id=tenant and t.chatbot_id=bot and t.id=mark;
    if charge.operation='chat' then perform private.ai_finish_context(mark,charge.status,verified); end if;
end;
$$;
revoke all on function private.ai_mark_stale(),private.ai_reconcile(uuid,uuid,uuid,jsonb,text)
    from public,anon,authenticated,service_role;

create or replace function private.builder_assert(tenant uuid,site uuid,bot uuid,w jsonb,a jsonb,publishing boolean) returns void
language plpgsql set search_path='' as $$
declare
    k text; entry jsonb; selected uuid;
    w_keys text[] := array['name','description','avatar','logo','primary','header','background','assistantBubble','visitorBubble',
        'welcome','suggestions','placeholder','icon','position','width','height','radius','theme','language','supportMessage',
        'whatsapp','email','leads','privacyUrl','showBranding','domains'];
    a_keys text[] := array['personality','instructions','dailyTokens','requestsPerMinute','knowledgeSourceIds'];
begin
    if jsonb_typeof(w) is distinct from 'object' or jsonb_typeof(a) is distinct from 'object' or
       not (w ?& w_keys) or not (a ?& a_keys) or w-w_keys<>'{}'::jsonb or a-a_keys-array['knowledgeDailyTokens','catalogDailyTokens','monthlyUsd']<>'{}'::jsonb then
        raise exception 'invalid_builder_shape' using errcode='22023';
    end if;
    foreach k in array array['name','description','welcome','placeholder','supportMessage','whatsapp','email','privacyUrl','icon','position','theme','language'] loop
        if jsonb_typeof(w->k) is distinct from 'string' then raise exception 'invalid_builder_text' using errcode='22023'; end if;
    end loop;
    if length(trim(w->>'name')) not between 2 and 120 or length(w->>'description')>500 or length(trim(w->>'welcome')) not between 1 and 500
       or length(trim(w->>'placeholder')) not between 1 and 100 or length(w->>'supportMessage')>320
       or length(w->>'email')>160 or (w->>'email'<>'' and w->>'email' !~ '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]+$')
       or (w->>'whatsapp'<>'' and w->>'whatsapp' !~ '^\+[1-9][0-9]{6,14}$')
       or length(w->>'privacyUrl')>600 or (w->>'privacyUrl'<>'' and w->>'privacyUrl' !~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?([/?#][^[:space:]<>]*)?$')
       or w->>'icon' not in ('message','sparkles','help') or w->>'position' not in ('left','right')
       or w->>'theme' not in ('light','dark','system') or w->>'language' not in ('en','ur','ur-Latn') then
        raise exception 'invalid_builder_property' using errcode='22023';
    end if;
    foreach k in array array['primary','header','background','assistantBubble','visitorBubble'] loop
        if jsonb_typeof(w->k) is distinct from 'string' or w->>k !~ '^#[0-9A-Fa-f]{6}$' then
            raise exception 'invalid_builder_color' using errcode='22023';
        end if;
    end loop;
    foreach k in array array['width','height','radius'] loop
        if jsonb_typeof(w->k) is distinct from 'number' or w->>k !~ '^[0-9]{1,3}$' then
            raise exception 'invalid_builder_dimension' using errcode='22023';
        end if;
    end loop;
    if (w->>'width')::integer not between 280 and 480 or (w->>'height')::integer not between 360 and 720
       or (w->>'radius')::integer not between 0 and 32 or not private.builder_png(w->'avatar') or not private.builder_png(w->'logo')
       or jsonb_typeof(w->'showBranding') is distinct from 'boolean' then
        raise exception 'invalid_builder_appearance' using errcode='22023';
    end if;
    if jsonb_typeof(w->'suggestions') is distinct from 'array' or jsonb_typeof(w->'domains') is distinct from 'array' then
        raise exception 'invalid_builder_lists' using errcode='22023';
    end if;
    if jsonb_array_length(w->'suggestions')>5 or jsonb_array_length(w->'domains')>12
       or (publishing and jsonb_array_length(w->'domains')=0) then
        raise exception 'invalid_builder_list_length' using errcode='22023';
    end if;
    for entry in select value from jsonb_array_elements(w->'suggestions') loop
        if jsonb_typeof(entry) is distinct from 'string' or length(trim(entry #>> '{}')) not between 1 and 120 then
            raise exception 'invalid_builder_suggestion' using errcode='22023';
        end if;
    end loop;
    for entry in select value from jsonb_array_elements(w->'domains') loop
        if jsonb_typeof(entry) is distinct from 'string' or length(entry #>> '{}')>253 or
           (entry #>> '{}') !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$' then
            raise exception 'invalid_builder_domain' using errcode='22023';
        end if;
    end loop;
    if jsonb_typeof(w->'leads') is distinct from 'object' or (w->'leads')-array['enabled','name','email','consent']<>'{}'::jsonb
       or jsonb_typeof(w->'leads'->'enabled') is distinct from 'boolean'
       or jsonb_typeof(w->'leads'->'name') is distinct from 'boolean'
       or jsonb_typeof(w->'leads'->'email') is distinct from 'boolean'
       or jsonb_typeof(w->'leads'->'consent') is distinct from 'string' or length(w->'leads'->>'consent')>320 then
        raise exception 'invalid_lead_preferences' using errcode='22023';
    end if;
    if publishing and w->'leads'->'enabled'='true'::jsonb and
       (w->>'privacyUrl'='' or trim(w->'leads'->>'consent')='' or (w->'leads'->'name'='false'::jsonb and w->'leads'->'email'='false'::jsonb)) then
        raise exception 'missing_lead_consent' using errcode='22023';
    end if;
    if jsonb_typeof(a->'personality') is distinct from 'string' or a->>'personality' not in ('professional','friendly','concise','warm')
       or jsonb_typeof(a->'instructions') is distinct from 'string' or length(a->>'instructions')>3000
       or jsonb_typeof(a->'dailyTokens') is distinct from 'number' or a->>'dailyTokens' !~ '^[0-9]{1,7}$'
       or jsonb_typeof(a->'requestsPerMinute') is distinct from 'number' or a->>'requestsPerMinute' !~ '^[0-9]{1,2}$'
       or jsonb_typeof(a->'knowledgeSourceIds') is distinct from 'array' then
        raise exception 'invalid_builder_ai' using errcode='22023';
    end if;
    if (a->>'dailyTokens')::integer not between 1000 and 1000000 or (a->>'requestsPerMinute')::integer not between 1 and 10
       or jsonb_array_length(a->'knowledgeSourceIds')>50 then raise exception 'invalid_builder_limits' using errcode='22023'; end if;
    foreach k in array array['knowledgeDailyTokens','catalogDailyTokens'] loop
        if a ? k and (jsonb_typeof(a->k)<>'number' or a->>k !~ '^[0-9]{1,8}$'
            or (a->>k)::integer not between 1000 and 10000000) then
            raise exception 'invalid_builder_limits' using errcode='22023';
        end if;
    end loop;
    if a ? 'monthlyUsd' and (jsonb_typeof(a->'monthlyUsd')<>'number' or a->>'monthlyUsd' !~ '^[0-9]{1,7}([.][0-9]{1,2})?$'
        or (a->>'monthlyUsd')::numeric not between 0.01 and 1000000) then
        raise exception 'invalid_builder_limits' using errcode='22023';
    end if;
    for entry in select value from jsonb_array_elements(a->'knowledgeSourceIds') loop
        begin selected := (entry #>> '{}')::uuid;
        exception when invalid_text_representation then raise exception 'invalid_builder_source' using errcode='22023'; end;
        if not exists(select 1 from public.knowledge_sources s where s.id=selected and s.organization_id=tenant
                      and s.website_id=site and s.chatbot_id=bot and s.source_type is not null) then
            raise exception 'invalid_builder_source_scope' using errcode='22023';
        end if;
    end loop;
end;
$$;
create or replace function private.builder_engine_settings(w jsonb,a jsonb) returns jsonb
language sql immutable set search_path='' as $$
    select jsonb_build_object('instructions',a->>'instructions','contact',left(concat_ws(' · ',
        nullif(w->>'email',''),case when w->>'whatsapp'<>'' then 'WhatsApp ' || (w->>'whatsapp') end),240),
        'dailyTokens',a->'dailyTokens','requestsPerMinute',a->'requestsPerMinute',
        'personality',a->>'personality','language',w->>'language','supportMessage',w->>'supportMessage') ||
        (a - array['personality','instructions','dailyTokens','requestsPerMinute','knowledgeSourceIds'])
$$;
create or replace function public.chat_test_begin(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    message text, output_limit integer, project_limit integer, attempts integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    settings jsonb; business text; prior jsonb; turn uuid; reserved integer;
    daily_tokens integer; rpm integer; now_at timestamptz;
    rate_reset timestamptz;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if length(trim(coalesce(message,''))) not between 1 and 2000
       or output_limit is null or output_limit not between 1 and 2048
       or attempts is null or attempts not between 1 and 2
       or project_limit is not null and project_limit not between 1 and 10000000 then
        raise exception 'chat_test_invalid' using errcode = '22023';
    end if;

    -- Serialize check+reserve across application replicas. The lock is released
    -- before streaming. Lock ordering matches the thread close path.
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    perform pg_advisory_xact_lock(hashtextextended(thread::text,0));
    now_at := clock_timestamp();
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
    if daily_tokens is null or rpm is null or rpm not between 1 and 10 then
        raise exception 'chat_test_invalid' using errcode = '22023';
    end if;
    if exists(select 1 from private.chat_test_turns t where t.organization_id=tenant and t.chatbot_id=bot and t.conversation_id=thread and t.status='pending'
        and t.created_at > now_at - interval '90 seconds') then
        raise exception 'chat_test_in_progress' using errcode = '55P03';
    end if;
    if (select count(*) from public.messages m where m.organization_id=tenant and m.conversation_id=thread) >= 79 then
        raise exception 'chat_test_conversation_limit' using errcode='54000';
    end if;
    select t.created_at+interval '1 minute' into rate_reset from private.chat_test_turns t
    where t.organization_id=tenant and t.chatbot_id=bot and t.operation='chat' and t.created_at>now_at-interval '1 minute'
    order by t.created_at desc offset (rpm-1) limit 1;
    if found then
        raise exception 'chat_test_rate_limit' using errcode='54000',
            detail=jsonb_build_object('limit',rpm,'windowResetAt',
                to_char(rate_reset at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('role', h.role, 'content', h.content) order by h.created_at,h.id),'[]'::jsonb)
    into prior from (
        select m.id,m.role,left(m.content,2000) as content,m.created_at from public.messages m
        where m.organization_id=tenant and m.conversation_id=thread and m.role in ('user','assistant')
        order by m.created_at desc,m.id desc limit 10
    ) h;
    -- Byte-based estimate covers instructions, serialization overhead, and output per attempt.
    reserved := attempts * (2048 + octet_length(settings::text) + octet_length(business)
        + octet_length(prior::text) + octet_length(message) + output_limit);
    turn := private.ai_hold(tenant,bot,thread,'chat','chat',settings,reserved);
    insert into public.messages (organization_id,conversation_id,role,content) values (tenant,thread,'user',message);
    return jsonb_build_object('turn',turn,'business',business,'settings',settings,'history',prior);
end;
$$;
create or replace function public.chat_test_begin(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    message text, output_limit integer, project_limit integer) returns jsonb
language sql security definer set search_path='' as $$
    select public.chat_test_begin(tenant,site,actor,bot,thread,message,output_limit,project_limit,1);
$$;
create or replace function private.knowledge_reserve(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid, job uuid,run uuid,
    amount integer, project_limit integer, mode text) returns uuid
language plpgsql security definer set search_path='' as $$
declare
    mark uuid; settings jsonb; j private.knowledge_jobs%rowtype;

begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if amount is null or amount not between 1 and 250000 or project_limit is not null and project_limit not between 1 and 10000000
       or mode is null or mode not in ('embedding','context') then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    if thread is null then
        select a.* into j from private.knowledge_jobs a where a.id=job and a.organization_id=tenant and a.website_id=site
            and a.actor=knowledge_reserve.actor and a.lease=run and a.state='processing' and a.expires_at > clock_timestamp()
            and exists(select 1 from public.knowledge_sources s where s.id=a.source_id and s.chatbot_id=bot and s.job_id=job)
            for update;
        if not found or mode <> 'embedding' then raise exception 'knowledge_busy' using errcode='55P03'; end if;
    elsif not private.knowledge_thread(tenant,site,actor,bot,thread) then
        raise exception 'knowledge_not_found' using errcode='P0002';
    end if;
    select b.configuration->'internalChat' into settings from public.chatbots b
    where b.organization_id=tenant and b.website_id=site and b.id=bot and b.status<>'paused';
    if settings->>'dailyTokens' is null then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    mark := private.ai_hold(tenant,bot,'00000000-0000-0000-0000-000000000000',mode,
        case when thread is null then 'knowledge' else 'chat' end,settings,amount);
    if mode='context' then
        update private.chat_test_turns t set status='completed' where t.organization_id=tenant and t.chatbot_id=bot and t.id=mark;
    end if;
    return mark;
end;
$$;
create or replace function public.knowledge_reserve_batch(tenant uuid,site uuid,actor uuid,bot uuid,job uuid,run uuid,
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
create or replace function public.chat_test_reserve_context(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    turn uuid, amount integer, project_limit integer) returns void
language plpgsql security definer set search_path='' as $$
declare mark uuid;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    if not exists(select 1 from private.chat_test_turns t
        where t.id=turn and t.conversation_id=thread and t.organization_id=tenant and t.chatbot_id=bot
          and t.status='pending' and t.operation='chat')
       or exists(select 1 from private.chat_test_turns t where t.organization_id=tenant and t.chatbot_id=bot and t.parent_turn_id=turn) then
        raise exception 'chat_test_context_unavailable' using errcode='55P03';
    end if;
    -- This RPC validates the open conversation and performs the shared budget check.
    mark := public.knowledge_reserve(tenant,site,actor,bot,thread,null,null,amount,project_limit,'context');
    update private.chat_test_turns t set status='pending',parent_turn_id=turn where t.organization_id=tenant and t.chatbot_id=bot and t.id=mark;
end;
$$;
create or replace function public.widget_begin(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    fingerprint text,message text,output_limit integer,project_limit integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; settings jsonb; prior jsonb; business text;
    rate_reset timestamptz; held integer; moment timestamptz; mark uuid;
begin
    if length(trim(coalesce(message,''))) not between 1 and 2000
       or output_limit is null or output_limit not between 1 and 2048 or project_limit is not null and project_limit not between 1 and 10000000
       or fingerprint is null or fingerprint !~ '^[a-f0-9]{64}$' then raise exception 'widget_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
    b := private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    if exists(select 1 from public.conversations c where c.organization_id=tenant and c.id=sid and c.channel='widget'
        and (c.handling<>'ai' or c.status not in ('open','pending'))) then
        raise exception 'support_conflict' using errcode='55P03';
    end if;
    moment := clock_timestamp();
    perform private.widget_charge('message-ip:'||fingerprint,date_trunc('minute',moment),8);
    if exists(select 1 from private.chat_test_turns t where t.organization_id=tenant and t.chatbot_id=bot and t.conversation_id=sid and t.status='pending'
              and t.created_at > moment-interval '90 seconds') then raise exception 'widget_busy' using errcode='55P03'; end if;
    if (select count(*) from private.widget_messages m where m.organization_id=tenant and m.session_id=sid)>=59 then
        raise exception 'chat_test_conversation_limit' using errcode='54000';
    end if;
    select t.created_at+interval '1 minute' into rate_reset from private.chat_test_turns t
    where t.organization_id=tenant and t.chatbot_id=bot and t.operation='chat' and t.created_at>moment-interval '1 minute'
    order by t.created_at desc offset ((b.published_ai->>'requestsPerMinute')::integer-1) limit 1;
    if found then
        raise exception 'widget_rate' using errcode='54000',detail=jsonb_build_object(
            'retryAt',to_char(rate_reset at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text;
    end if;
    settings := private.builder_engine_settings(b.published_widget,b.published_ai);
    select w.name into business from public.websites w where w.id=site and w.organization_id=tenant;
    if exists(select 1 from public.conversations c where c.organization_id=tenant and c.id=sid and c.channel='widget') then
        select coalesce(jsonb_agg(jsonb_build_object('role',q.role,'content',q.content) order by q.created_at,q.id),'[]'::jsonb)
        into prior from (select m.id,m.created_at,case when m.role='agent' then 'assistant' else m.role end as role,
            left(m.content,2000) as content from public.messages m where m.organization_id=tenant and m.conversation_id=sid
            and m.role in ('user','assistant','agent') order by m.created_at desc,m.id desc limit 10) q;
    else
        select coalesce(jsonb_agg(jsonb_build_object('role',q.role,'content',q.content) order by q.created_at,q.id),'[]'::jsonb)
        into prior from (select m.id,m.created_at,m.role,left(m.content,2000) as content
            from private.widget_messages m where m.session_id=sid and m.organization_id=tenant order by m.created_at desc,m.id desc limit 10) q;
    end if;
    held := (2048 + octet_length(settings::text)+octet_length(business)+octet_length(prior::text)+octet_length(message)+output_limit);
    mark := private.ai_hold(tenant,bot,sid,'chat','chat',b.published_ai,held);
    insert into private.widget_messages(organization_id,session_id,role,content) values(tenant,sid,'user',message);
    return jsonb_build_object('turn',mark,'settings',settings,'business',business,'history',prior);
end;
$$;
create or replace function public.widget_reserve(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    turn uuid,amount integer,project_limit integer,mode text) returns uuid
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype;  mark uuid;
begin
    if not uses_live or amount is null or amount not between 1 and 250000 or
        project_limit is not null and project_limit not between 1 and 10000000 or mode is null or mode not in ('embedding','context') then
        raise exception 'widget_invalid' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
    b := private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    if exists(select 1 from public.conversations c join private.chat_test_turns t on t.organization_id=c.organization_id
        and t.conversation_id=c.id and t.chatbot_id=c.chatbot_id where c.organization_id=tenant and c.id=sid and c.channel='widget'
        and t.id=turn and (c.handling<>'ai' or c.status not in ('open','pending') or c.handling_revision is distinct from t.support_revision)) then
        raise exception 'support_conflict' using errcode='55P03';
    end if;
    if not exists(select 1 from private.chat_test_turns t where t.id=turn and t.organization_id=tenant
        and t.chatbot_id=bot and t.conversation_id=sid and t.operation='chat' and t.status='pending') then
        raise exception 'widget_scope' using errcode='P0002';
    end if;
    if mode='context' and exists(select 1 from private.chat_test_turns t where t.organization_id=tenant and t.chatbot_id=bot and t.parent_turn_id=turn) then
        raise exception 'widget_busy' using errcode='55P03';
    end if;
    mark := private.ai_hold(tenant,bot,'00000000-0000-0000-0000-000000000000',mode,'chat',
        b.published_ai,amount,case when mode='context' then turn end);
    return mark;
end;
$$;
create or replace function public.woo_embed(tenant uuid,site uuid,store uuid,run uuid,operation text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.woo_connections; b public.chatbots;  mark uuid;
    amount integer; project_limit integer;
begin
    select * into c from private.woo_connections where (organization_id,website_id,id)=(tenant,site,store);
    select * into b from public.chatbots where (organization_id,website_id,id)=(tenant,site,c.chatbot_id)
        and status='active' and published_at is not null;
    if not found or not exists(select 1 from private.woo_jobs where (organization_id,website_id,connection_id)=(tenant,site,store)
      and state='running' and lease=run and lease_until>clock_timestamp()) then return null; end if;
    if operation='plan' then
        return jsonb_build_object('bot',b.id,'ids',coalesce((select jsonb_agg((r.value->>'id')::bigint)
            from jsonb_array_elements(payload) r where not exists(
                select 1 from private.woo_products p where (p.organization_id,p.website_id,p.connection_id,p.product_id)
                =(tenant,site,store,(r.value->>'id')::bigint) and p.embedding is not null
                  and p.product->>'embeddingText'=r.value->>'text'
            )),'[]'::jsonb));
    end if;
    amount := (payload->>'amount')::integer;
    project_limit := (payload->>'projectLimit')::integer;
    if operation<>'reserve' or amount is null or amount not between 1 and 48000 or project_limit is not null and
        project_limit not between 1 and 10000000 then raise exception 'woo_embedding' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    mark := private.ai_hold(tenant,b.id,'00000000-0000-0000-0000-000000000000','embedding','catalog',b.published_ai,amount);
    return to_jsonb(mark);
end;
$$;
create or replace function public.support_widget(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    operation text,payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; c public.conversations%rowtype; f jsonb; form jsonb; existing uuid; reply uuid;
    result jsonb; field_config jsonb; k text; lead_id uuid; state text; current_reply uuid; created_thread boolean := false; denial text;
begin
    if not uses_live then raise exception 'support_scope' using errcode='P0002'; end if;
    if operation in ('begin','finish') then
        perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    end if;
    if operation not in ('history','guard') then
        perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
    end if;
    b := private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    select * into c from public.conversations t where t.id=sid and t.organization_id=tenant
        and t.chatbot_id=bot and t.channel='widget';
    if operation='enable_resume' then
        update private.widget_sessions s set expires_at=expires_at+interval '23 hours 45 minutes'
        where s.id=sid and s.organization_id=tenant and s.expires_at<clock_timestamp()+interval '16 minutes';
        return '{}'::jsonb;
    end if;
    if operation='close' then
        perform private.support_cancel_turns(tenant,bot,sid);
        return public.widget_session(sid,tenant,site,bot,request_origin,uses_live,'close');
    end if;
    if operation='resume' then
        return jsonb_build_object('publicId',b.widget_public_id);
    end if;
    if operation='guard' then
        return jsonb_build_object('active',coalesce(c.handling='ai' and c.status in ('open','pending') and
            c.handling_revision=(payload->>'revision')::bigint,false));
    end if;
    if operation='history' then
        return jsonb_build_object('widget',b.published_widget,'publicId',b.widget_public_id,
            'handling',coalesce(c.handling,'ai'),'status',coalesce(c.status,'open'),
            'streaming',coalesce(c.handling='ai' and c.status in ('open','pending') and exists(
                select 1 from private.chat_test_turns t where t.organization_id=tenant and t.chatbot_id=bot and t.conversation_id=sid
                and t.operation='chat' and t.status='pending' and t.created_at>clock_timestamp()-interval '90 seconds'),false),
            'leadForm',case when b.support_lead_form->>'enabled'='true' then b.support_lead_form end,
            'leadFormRevision',case when b.support_lead_form->>'enabled'='true' then b.support_form_revision end,
            'leadSaved',exists(select 1 from public.leads l where l.organization_id=tenant and l.conversation_id=sid and l.source='website_widget'),
            'messages',case when c.id is null then
                public.widget_session(sid,tenant,site,bot,request_origin,uses_live,'history')->'messages'
                else (select coalesce(jsonb_agg(to_jsonb(x) order by x."createdAt",x.id),'[]') from (
                    select m.id,m.role,m.content,m.citations,m.created_at as "createdAt" from public.messages m
                    where m.organization_id=tenant and m.conversation_id=sid and m.role in ('user','assistant','agent')
                    order by m.created_at desc,m.id desc limit 60) x) end);
    end if;
    if c.id is null and operation in ('begin','request','lead') then
        c := private.support_thread(sid,tenant,bot);
        created_thread := true;
        insert into public.messages(id,organization_id,conversation_id,role,content,citations,created_at)
        select m.id,tenant,sid,m.role,m.content,m.citations,m.created_at from private.widget_messages m
        where m.organization_id=tenant and m.session_id=sid on conflict (id) do nothing;
    end if;
    if operation='finish' then
        state := payload->>'result';
        if c.id is null or c.handling<>'ai' or c.status not in ('open','pending')
            or c.handling_revision is distinct from (payload->>'revision')::bigint then state := 'cancelled'; end if;
        select m.id into reply from public.messages m where m.organization_id=tenant and m.conversation_id=sid and m.role='user'
            order by m.created_at desc,m.id desc limit 1;
        perform public.widget_finish(sid,tenant,site,bot,request_origin,uses_live,(payload->>'turn')::uuid,
            state,case when state='completed' then payload->>'answer' end,payload->'usage');
        if state='completed' then
            select m.id into current_reply from public.messages m where m.organization_id=tenant and m.conversation_id=sid and m.role='assistant'
            order by m.created_at desc,m.id desc limit 1;
            update public.messages m set reply_to=reply,fallback=(payload->>'fallback')::boolean
            where m.organization_id=tenant and m.conversation_id=sid and m.id=current_reply;
        end if;
        return jsonb_build_object('accepted',state='completed');
    end if;
    if c.id is null or c.status in ('resolved','closed') then raise exception 'support_closed' using errcode='P0002'; end if;
    if operation='begin' then
        if c.handling in ('requested','human') then
            if length(trim(coalesce(payload->>'message',''))) not between 1 and 2000 then
                raise exception 'support_invalid' using errcode='22023';
            end if;
            perform private.widget_charge('message-ip:'||(payload->>'fingerprint'),date_trunc('minute',clock_timestamp()),8);
            perform private.widget_charge('human-message-session:'||sid::text,date_trunc('day',clock_timestamp(),'UTC'),100);
            insert into public.messages(organization_id,conversation_id,role,content)
                values (tenant,sid,'user',payload->>'message');
            return jsonb_build_object('handling',c.handling);
        end if;
        begin
            result := public.widget_begin(sid,tenant,site,bot,request_origin,uses_live,payload->>'fingerprint',
                payload->>'message',(payload->>'outputLimit')::integer,(payload->>'projectLimit')::integer);
        exception when program_limit_exceeded then
            get stacked diagnostics denial=pg_exception_detail;
            if SQLERRM like 'ai_%' then
                perform private.support_notify(tenant,'usage_limit',bot,null,(clock_timestamp() at time zone 'UTC')::date::text);
            end if;
            if created_thread and not exists(select 1 from public.messages m where m.organization_id=tenant and m.conversation_id=sid) then
                delete from public.conversations where organization_id=tenant and id=sid;
            end if;
            return jsonb_build_object('limit',true,'reason',SQLERRM,'detail',denial);
        end;
        update private.chat_test_turns set support_revision=c.handling_revision
            where id=(result->>'turn')::uuid and organization_id=tenant and chatbot_id=bot and conversation_id=sid;
        return result||jsonb_build_object('revision',c.handling_revision);
    elsif operation='request' then
        if c.handling='ai' then
            update public.conversations set handling='requested',handling_revision=handling_revision+1,
                handover_at=coalesce(handover_at,clock_timestamp()),last_activity_at=clock_timestamp()
                where id=sid and organization_id=tenant;
            perform private.support_activity_event(tenant,sid,null,'handover_requested');
            perform private.support_notify(tenant,'handover',sid,c.assigned_to,'',true);
            return jsonb_build_object('handling','requested');
        end if;
        return jsonb_build_object('handling',c.handling);
    elsif operation='lead' then
        select id into existing from public.leads l where l.organization_id=tenant and l.conversation_id=sid and l.source='website_widget';
        if existing is not null then return jsonb_build_object('saved',true); end if;
        form := b.support_lead_form;
        if (payload->>'revision')::uuid is distinct from b.support_form_revision then
            raise exception 'support_form_changed' using errcode='55P03';
        end if;
        f := payload->'fields';
        if form->'enabled' is distinct from 'true'::jsonb or payload->'consent' is distinct from 'true'::jsonb
            or not private.support_valid_fields(f) or f='{}' then
            raise exception 'support_consent' using errcode='22023';
        end if;
        for k in select jsonb_object_keys(f) loop
            if not exists(select 1 from jsonb_array_elements(form->'fields') v where v->>'key'=k)
                or jsonb_typeof(f->k) is distinct from 'string' or length(trim(f->>k)) not between 1 and 1800 then
                raise exception 'support_field' using errcode='22023';
            end if;
        end loop;
        for field_config in select value from jsonb_array_elements(form->'fields') loop
            if field_config->'required'='true'::jsonb and not (f ? (field_config->>'key')) then
                raise exception 'support_required' using errcode='22023';
            end if;
        end loop;
        insert into public.leads(organization_id,website_id,chatbot_id,conversation_id,name,email,fields,
            source,consent_at,consent_disclosure,request_id,assigned_to)
        values (tenant,site,bot,sid,f->>'fullName',f->>'email',f,'website_widget',clock_timestamp(),form->>'disclosure',
            (payload->>'requestId')::uuid,c.assigned_to) returning id into lead_id;
        perform private.support_activity_event(tenant,null,lead_id,'captured');
        perform private.support_notify(tenant,'new_lead',lead_id,c.assigned_to);
        return jsonb_build_object('saved',true);
    end if;
    raise exception 'support_invalid' using errcode='22023';
end;
$$;
create or replace function public.chat_test_finish(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    turn uuid, result text, answer text, usage jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare reserved integer; reported bigint; verified bigint;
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
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    reported := private.ai_usage_tokens(usage,false);
    if usage->'singleAttempt'='true'::jsonb then verified := reported; end if;
    update private.chat_test_turns t set status=result, actual_tokens=verified,
        estimated_usd=private.ai_settled_usd(t,usage,verified)
    where t.id=turn and t.organization_id=tenant and t.chatbot_id=bot and t.conversation_id=thread
        and t.operation='chat' and t.status='pending' returning t.reserved_tokens into reserved;
    if not found then raise exception 'chat_test_not_found' using errcode = 'P0002'; end if;
    perform private.ai_finish_context(turn,result,verified);
    if result='completed' then
        insert into public.messages(organization_id,conversation_id,role,content,citations)
          values(tenant,thread,'assistant',answer,coalesce(usage->'citations','[]'::jsonb));
    end if;
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
    values (tenant,'internal_chat',coalesce(reported,0),
            (coalesce(usage,'{}'::jsonb) - 'citations') || jsonb_build_object('chatbotId',bot,'status',result,'reservedTokens',reserved,'reservationId',turn));
end;
$$;
create or replace function public.widget_finish(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    turn uuid,result text,answer text,usage jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare held integer; reported bigint; verified bigint; final_result text := result;
begin
    if result is null or result not in ('completed','failed','cancelled','timeout') or
        (result='completed' and length(trim(coalesce(answer,''))) not between 1 and 16000) then raise exception 'widget_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
    perform private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    if final_result='completed' and exists(
        select 1 from public.conversations c join private.chat_test_turns t on t.organization_id=c.organization_id
            and t.conversation_id=c.id and t.chatbot_id=c.chatbot_id
        where c.organization_id=tenant and c.id=sid and c.chatbot_id=bot and c.channel='widget' and t.id=turn
            and (c.handling<>'ai' or c.status not in ('open','pending') or c.handling_revision is distinct from t.support_revision)
    ) then
        final_result := 'cancelled';
    end if;
    reported := private.ai_usage_tokens(usage,false);
    if usage->'singleAttempt'='true'::jsonb then verified := reported; end if;
    update private.chat_test_turns t set status=final_result, actual_tokens=verified,
        estimated_usd=private.ai_settled_usd(t,usage,verified) where t.id=turn and t.organization_id=tenant
        and t.chatbot_id=bot and t.conversation_id=sid and t.operation='chat' and t.status='pending' returning t.reserved_tokens into held;
    if not found then raise exception 'widget_scope' using errcode='P0002'; end if;
    perform private.ai_finish_context(turn,final_result,verified);
    if final_result='completed' then
        insert into private.widget_messages(organization_id,session_id,role,content,citations)
            values(tenant,sid,'assistant',answer,coalesce(usage->'citations','[]'::jsonb));
    end if;
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
        values(tenant,'development_widget',coalesce(reported,0),
            (coalesce(usage,'{}'::jsonb)-'citations')||jsonb_build_object('chatbotId',bot,'status',final_result,'reservedTokens',held,'live',uses_live,'reservationId',turn));
end;
$$;
create function public.knowledge_embed_finish(tenant uuid,bot uuid,mark uuid,usage jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare charge private.chat_test_turns%rowtype; reported bigint; verified bigint;
begin
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    reported := private.ai_usage_tokens(usage,true);
    if usage->'singleAttempt'='true'::jsonb then verified := reported; end if;
    update private.chat_test_turns t set status=case when reported is not null then 'completed' else 'failed' end,
        actual_tokens=verified, estimated_usd=private.ai_settled_usd(t,usage,verified)
    where t.id=mark and t.organization_id=tenant and t.chatbot_id=bot and t.operation='embedding'
        and (t.status='pending' or (t.stale_at is not null and t.actual_tokens is null and verified is not null))
    returning t.* into charge;
    if not found then
        if verified is not null and exists(select 1 from private.chat_test_turns t where t.id=mark and t.organization_id=tenant and t.chatbot_id=bot
            and t.operation='embedding' and t.actual_tokens=verified) then return; end if;
        raise exception 'knowledge_not_found' using errcode='P0002';
    end if;
    -- Deleted parents do not undo reservations or generate orphan usage logs.
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
    select charge.organization_id,'internal_embedding',coalesce(reported,0),
        coalesce(usage,'{}'::jsonb)||jsonb_build_object('chatbotId',charge.chatbot_id,'reservedTokens',charge.reserved_tokens,'status',charge.status,'reservationId',mark)
    where exists(select 1 from public.organizations o where o.id=charge.organization_id);
end;
$$;
revoke all on function public.knowledge_embed_finish(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.knowledge_embed_finish(uuid,uuid,uuid,jsonb) to service_role;

-- Compatibility for workers that still use the original opaque hold ID.
create or replace function public.knowledge_embed_finish(mark uuid,usage jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare charge private.chat_test_turns;
begin
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    select * into charge from private.chat_test_turns t where t.id=mark and t.operation='embedding';
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    perform public.knowledge_embed_finish(charge.organization_id,charge.chatbot_id,mark,usage);
end;
$$;

create or replace function public.support_usage(tenant uuid,filters jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare first_day date := (filters->>'from')::date; last_day date := (filters->>'to')::date;
    start_at timestamptz := first_day::timestamp at time zone 'UTC';
    end_at timestamptz := (last_day+1)::timestamp at time zone 'UTC';
    today_at timestamptz := date_trunc('day',clock_timestamp(),'UTC');
    site uuid := (filters->>'website')::uuid; bot uuid := (filters->>'bot')::uuid; data jsonb;
begin
    if not private.support_member(tenant,true) then raise exception 'support_denied' using errcode='42501'; end if;
    if first_day is null or last_day is null or last_day-first_day not between 0 and 365 then
        raise exception 'support_dates' using errcode='22023';
    end if;
    with bots as (
        select b.id,b.name,b.website_id,w.name as website_name,
            case when b.status='active' and b.published_ai->>'dailyTokens' ~ '^[0-9]{1,9}$'
                then (b.published_ai->>'dailyTokens')::bigint end as published_budget,
            case when b.configuration->'internalChat'->>'dailyTokens' ~ '^[0-9]{1,9}$'
                then (b.configuration->'internalChat'->>'dailyTokens')::bigint end as private_budget
        from public.chatbots b join public.websites w on w.organization_id=b.organization_id and w.id=b.website_id
        where b.organization_id=tenant and (site is null or b.website_id=site) and (bot is null or b.id=bot)
    ), ledger as (
        select t.bucket,t.created_at,t.operation,t.actual_tokens,t.reserved_tokens,t.status,t.estimated_usd,t.chatbot_id,
            b.website_id,b.website_name,b.name, verified.metadata
        from private.ai_charges t join bots b on b.id=t.chatbot_id
        left join lateral (
            select u.metadata from public.usage_logs u where u.organization_id=tenant and u.metadata ? 'reservationId'
                and u.metadata->>'reservationId'=t.id::text and u.metadata->'singleAttempt'='true'
                and private.ai_usage_tokens(u.metadata,t.operation='embedding')=t.actual_tokens
                order by u.created_at desc,u.id desc limit 1
        ) verified on t.actual_tokens is not null and t.operation in ('chat','embedding')
        where t.organization_id=tenant and t.created_at>=start_at and t.created_at<end_at
    ), grouped as (
        select (created_at at time zone 'UTC')::date as day,to_char(created_at at time zone 'UTC','YYYY-MM') as month,
            website_id,website_name,chatbot_id,name,
            grouping((created_at at time zone 'UTC')::date,to_char(created_at at time zone 'UTC','YYYY-MM'),website_id,chatbot_id) as dimension,
            coalesce(sum((metadata->>'inputTokens')::bigint) filter(where operation='chat'),0) as input,
            coalesce(sum((metadata->>'outputTokens')::bigint) filter(where operation='chat'),0) as output,
            coalesce(sum(actual_tokens) filter(where bucket='chat'),0) as chat_tokens,
            coalesce(sum(actual_tokens) filter(where bucket='knowledge'),0) as knowledge_tokens,
            coalesce(sum(actual_tokens) filter(where bucket='catalog'),0) as catalog_tokens,
            coalesce(sum(actual_tokens) filter(where bucket='legacy'),0) as legacy_tokens,
            coalesce(sum(actual_tokens) filter(where operation='embedding'),0) as embeddings,
            coalesce(sum(estimated_usd) filter(where bucket='chat'),0) as chat_usd,
            coalesce(sum(estimated_usd) filter(where bucket='knowledge'),0) as knowledge_usd,
            coalesce(sum(estimated_usd) filter(where bucket='catalog'),0) as catalog_usd,
            coalesce(sum(actual_tokens) filter(where operation='chat' and metadata is null),0) as unsplit,
            coalesce(sum(reserved_tokens) filter(where actual_tokens is null and status<>'pending'),0) as conservative,
            coalesce(sum(reserved_tokens) filter(where status='pending'),0) as pending,
            coalesce(sum(coalesce(actual_tokens,reserved_tokens)),0) as accounted,
            sum(estimated_usd) as estimated_usd
        from ledger group by grouping sets ((), ((created_at at time zone 'UTC')::date),
            (to_char(created_at at time zone 'UTC','YYYY-MM')), (website_id,website_name), (chatbot_id,name))
    ), quota as (
        select b.id,b.name,b.published_budget,b.private_budget,
            private.ai_daily(tenant,b.id,'knowledge',coalesce((cb.configuration->'internalChat'->>'knowledgeDailyTokens')::integer,p.default_knowledge_tokens),today_at) as knowledge,
            private.ai_daily(tenant,b.id,'catalog',coalesce((cb.published_ai->>'catalogDailyTokens')::integer,p.default_catalog_tokens),today_at) as catalog,
            coalesce((cb.configuration->'internalChat'->>'monthlyUsd')::numeric,p.default_monthly_usd) as private_monthly_usd,
            coalesce((cb.published_ai->>'monthlyUsd')::numeric,p.default_monthly_usd) as published_monthly_usd,
            (select coalesce(sum(a.charged_usd),0) from private.ai_charges a where a.organization_id=tenant and a.chatbot_id=b.id
                and (a.created_at>=date_trunc('month',today_at,'UTC') or a.status='pending'
                    or (a.actual_tokens is null and a.stale_at>=date_trunc('month',today_at,'UTC')))) as monthly_spend,
            coalesce(sum(coalesce(t.actual_tokens,t.reserved_tokens)),0) as accounted,
            coalesce(sum(t.reserved_tokens) filter(where t.status='pending'),0) as pending
        from bots b join public.chatbots cb on cb.id=b.id and cb.organization_id=tenant
        left join private.ai_policy p on true
        left join private.ai_charges t on t.organization_id=tenant and t.chatbot_id=b.id
            and t.bucket in ('chat','legacy') and (t.created_at>=today_at or t.status='pending' or (t.actual_tokens is null and t.stale_at>=today_at))
        group by b.id,b.name,b.published_budget,b.private_budget,cb.configuration,cb.published_ai,p.default_monthly_usd,p.default_catalog_tokens,p.default_knowledge_tokens
    )
    select jsonb_build_object(
        'total',(select to_jsonb(g) from grouped g where dimension=15),
        'daily',(select coalesce(jsonb_agg(to_jsonb(g) order by day),'[]') from grouped g where dimension=7),
        'monthly',(select coalesce(jsonb_agg(to_jsonb(g) order by month),'[]') from grouped g where dimension=11),
        'websites',(select coalesce(jsonb_agg(to_jsonb(g) order by accounted desc,website_id),'[]') from grouped g where dimension=13),
        'chatbots',(select coalesce(jsonb_agg(to_jsonb(g) order by accounted desc,chatbot_id),'[]') from grouped g where dimension=14),
        'quota',(select coalesce(jsonb_agg(to_jsonb(q)||jsonb_build_object(
            'published_remaining',case when published_budget is not null then greatest(published_budget-accounted,0) end,
            'private_remaining',case when private_budget is not null then greatest(private_budget-accounted,0) end)
            order by name,id),'[]') from quota q)
    ) into data;
    return data;
end;
$$;

-- A session may expire or be revoked while the provider is streaming. Recover
-- its metering without reopening the conversation or writing a late answer.
create function public.ai_finish_unpublished(tenant uuid, bot uuid, thread uuid, turn uuid, usage jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare verified bigint; charge private.chat_test_turns;
begin
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    if usage->'singleAttempt'='true'::jsonb then verified := private.ai_usage_tokens(usage,false); end if;
    if verified is null then raise exception 'ai_usage_invalid' using errcode='22023'; end if;
    update private.chat_test_turns t set status=case when t.status='pending' then 'failed' else t.status end,
        actual_tokens=verified, estimated_usd=private.ai_settled_usd(t,usage,verified)
    where t.organization_id=tenant and t.chatbot_id=bot and t.conversation_id=thread and t.id=turn
        and t.operation='chat' and t.category='chat' and t.actual_tokens is null
        and t.status in ('pending','cancelled','failed','timeout') returning t.* into charge;
    if not found then return; end if;
    perform private.ai_finish_context(turn,charge.status,verified);
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
    select tenant,'internal_chat',verified,jsonb_build_object('chatbotId',bot,'status',charge.status,
        'reservedTokens',charge.reserved_tokens,'reservationId',turn,'singleAttempt',true,
        'inputTokens',usage->'inputTokens','outputTokens',usage->'outputTokens','estimatedUsd',charge.estimated_usd)
    where exists(select 1 from public.organizations o where o.id=tenant);
end;
$$;
revoke all on function public.ai_finish_unpublished(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ai_finish_unpublished(uuid,uuid,uuid,uuid,jsonb) to service_role;

create or replace function private.widget_charge(subject_id text, time_bucket timestamptz, cap integer) returns void
language plpgsql set search_path='' as $$
declare hits_now integer; reset_at timestamptz;
begin
    insert into private.widget_limits as r(bucket,subject,hits) values(time_bucket,subject_id,1)
    on conflict(bucket,subject) do update set hits=r.hits+1 where r.hits<cap returning hits into hits_now;
    if hits_now is null then
        reset_at := time_bucket + case when subject_id like 'open-day:%' or subject_id like 'human-message-session:%' then interval '24 hours' else interval '1 minute' end;
        raise exception 'widget_rate' using errcode='54000',
            detail=jsonb_build_object('retryAt',to_char(reset_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text;
    end if;
end;
$$;
