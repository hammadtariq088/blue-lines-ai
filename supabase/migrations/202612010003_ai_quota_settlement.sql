-- Retain the original estimate for audit and for reservations whose final usage is unknown.
alter table private.chat_test_turns
    add column actual_tokens bigint check (actual_tokens >= 0 and status <> 'pending'),
    add column estimated_usd numeric check (estimated_usd >= 0),
    add column parent_turn_id uuid references private.chat_test_turns(id) check (parent_turn_id is null or operation='context');
create unique index ai_one_context_hold_per_turn on private.chat_test_turns(parent_turn_id)
    where parent_turn_id is not null;
create index ai_pending_reservations on private.chat_test_turns(created_at) where status='pending';

-- Old clients could retry an uncertain paid request. Their reported usage only
-- describes the final attempt. Keep their reservation conservative.
create function private.ai_usage_tokens(usage jsonb, embedding boolean) returns bigint
language sql immutable set search_path='' as $$
    select case
        when jsonb_typeof(usage->'inputTokens')='number' and usage->>'inputTokens' ~ '^[0-9]{1,12}$'
         and (embedding or (jsonb_typeof(usage->'outputTokens')='number' and usage->>'outputTokens' ~ '^[0-9]{1,12}$'))
        then (usage->>'inputTokens')::bigint + case when embedding then 0 else (usage->>'outputTokens')::bigint end
    end;
$$;

create function private.ai_usage_cost(usage jsonb) returns numeric
language sql immutable set search_path='' as $$
    select case when jsonb_typeof(usage->'estimatedUsd')='number'
                 and (usage->>'estimatedUsd')::numeric between 0 and 1000000
                then (usage->>'estimatedUsd')::numeric end;
$$;

-- Pending holds carry over midnight. Once finalized, charges are attributed to
-- the UTC day on which the reservation was made.
create function private.ai_quota_totals(bot uuid, day_start timestamptz)
returns table(project_accounted bigint, chatbot_accounted bigint, project_pending bigint, chatbot_pending bigint,
              project_actual bigint, chatbot_actual bigint, project_cost numeric, chatbot_cost numeric)
language sql stable set search_path='' as $$
    select coalesce(sum(coalesce(t.actual_tokens,t.reserved_tokens)),0)::bigint,
           coalesce(sum(coalesce(t.actual_tokens,t.reserved_tokens)) filter (where t.chatbot_id=bot),0)::bigint,
           coalesce(sum(t.reserved_tokens) filter (where t.status='pending'),0),
           coalesce(sum(t.reserved_tokens) filter (where t.status='pending' and t.chatbot_id=bot),0),
           coalesce(sum(t.actual_tokens),0)::bigint, coalesce(sum(t.actual_tokens) filter (where t.chatbot_id=bot),0)::bigint,
           coalesce(sum(t.estimated_usd),0), coalesce(sum(t.estimated_usd) filter (where t.chatbot_id=bot),0)
    from private.chat_test_turns t where t.created_at>=day_start or t.status='pending';
$$;

create function private.ai_quota_scope(limit_tokens integer, accounted bigint, pending bigint, actual bigint, cost numeric)
returns jsonb language sql immutable set search_path='' as $$
    select jsonb_build_object('budget',limit_tokens,'accounted',accounted,'pending',pending,
        'finalized',accounted-pending,'actual',actual,'estimatedUsd',cost,'remaining',greatest(0,limit_tokens-accounted));
$$;

create function private.ai_quota_snapshot(bot uuid, actor uuid, daily integer, project_limit integer,
    day_start timestamptz, requested integer)
returns jsonb language sql stable set search_path='' as $$
    select jsonb_build_object(
        'resetAt',to_char((day_start at time zone 'UTC')+interval '24 hours','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'requestedTokens',requested,'projectBudget',project_limit,
        'chatbot',private.ai_quota_scope(daily,q.chatbot_accounted,q.chatbot_pending,q.chatbot_actual,q.chatbot_cost),
        'project',case when exists(select 1 from public.profiles p where p.id=actor and p.platform_role='platform_admin')
            then private.ai_quota_scope(project_limit,q.project_accounted,q.project_pending,q.project_actual,q.project_cost) end
    )
    from private.ai_quota_totals(bot,day_start) q;
$$;

create function public.chat_test_usage(tenant uuid, site uuid, actor uuid, bot uuid, project_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare daily integer;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if project_limit is null or project_limit not between 1 and 10000000 then
        raise exception 'chat_test_invalid' using errcode='22023';
    end if;
    select (b.configuration->'internalChat'->>'dailyTokens')::integer into daily from public.chatbots b
    where b.organization_id=tenant and b.website_id=site and b.id=bot;
    if daily is null then raise exception 'chat_test_not_found' using errcode='P0002'; end if;
    return private.ai_quota_snapshot(bot,actor,daily,project_limit,date_trunc('day',clock_timestamp(),'UTC'),null);
end;
$$;
revoke all on function public.chat_test_usage(uuid,uuid,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.chat_test_usage(uuid,uuid,uuid,uuid,integer) to service_role;

-- The parent response reports all input, including RAG context. Release a
-- linked context estimate only when the parent has verified terminal usage.
create function private.ai_finish_context(turn uuid, terminal_status text, actual bigint)
returns void language sql set search_path='' as $$
    update private.chat_test_turns t set status=terminal_status,
        actual_tokens=case when actual is not null then 0 end
    where t.parent_turn_id=turn and t.operation='context' and t.status='pending';
$$;

revoke all on function private.ai_usage_tokens(jsonb,boolean),private.ai_usage_cost(jsonb),
    private.ai_quota_totals(uuid,timestamptz),private.ai_quota_scope(integer,bigint,bigint,bigint,numeric),
    private.ai_quota_snapshot(uuid,uuid,integer,integer,timestamptz,integer),private.ai_finish_context(uuid,text,bigint)
from public,anon,authenticated;

create or replace function public.chat_test_begin(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    message text, output_limit integer, project_limit integer, attempts integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    settings jsonb; business text; prior jsonb; turn uuid; reserved integer;
    daily_tokens integer; rpm integer; now_at timestamptz; day_start timestamptz;
    project_used bigint; chatbot_used bigint; reason text; rate_reset timestamptz;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if length(trim(coalesce(message,''))) not between 1 and 2000
       or output_limit is null or output_limit not between 1 and 2048
       or attempts is null or attempts not between 1 and 2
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
    if daily_tokens is null or rpm is null or rpm not between 1 and 10 then
        raise exception 'chat_test_invalid' using errcode = '22023';
    end if;
    if exists(select 1 from private.chat_test_turns t where t.conversation_id=thread and t.status='pending'
        and t.created_at > now_at - interval '90 seconds') then
        raise exception 'chat_test_in_progress' using errcode = '55P03';
    end if;
    if (select count(*) from public.messages m where m.organization_id=tenant and m.conversation_id=thread) >= 79 then
        raise exception 'chat_test_conversation_limit' using errcode='54000';
    end if;
    select t.created_at+interval '1 minute' into rate_reset from private.chat_test_turns t
    where t.chatbot_id=bot and t.operation='chat' and t.created_at>now_at-interval '1 minute'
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
    select q.project_accounted,q.chatbot_accounted into project_used,chatbot_used
    from private.ai_quota_totals(bot,day_start) q;
    if chatbot_used+reserved>daily_tokens or project_used+reserved>project_limit then
        reason := case when chatbot_used+reserved>daily_tokens and project_used+reserved>project_limit
                       then 'chat_test_both_budgets_exhausted'
                       when chatbot_used+reserved>daily_tokens then 'chat_test_chatbot_budget_exhausted'
                       else 'chat_test_project_budget_exhausted' end;
        raise exception using message=reason,errcode='54000',
            detail=private.ai_quota_snapshot(bot,actor,daily_tokens,project_limit,day_start,reserved)::text;
    end if;

    insert into private.chat_test_turns (organization_id,chatbot_id,conversation_id,reserved_tokens)
    values (tenant,bot,thread,reserved) returning id into turn;
    insert into public.messages (organization_id,conversation_id,role,content) values (tenant,thread,'user',message);
    return jsonb_build_object('turn',turn,'business',business,'settings',settings,'history',prior);
end;
$$;

-- Older backends retain their two-attempt estimate until they pass attempts explicitly.
create or replace function public.chat_test_begin(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    message text, output_limit integer, project_limit integer) returns jsonb
language sql security definer set search_path='' as $$
    select public.chat_test_begin(tenant,site,actor,bot,thread,message,output_limit,project_limit,2);
$$;
revoke all on function public.chat_test_begin(uuid,uuid,uuid,uuid,uuid,text,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.chat_test_begin(uuid,uuid,uuid,uuid,uuid,text,integer,integer,integer) to service_role;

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
        estimated_usd=case when verified is not null then private.ai_usage_cost(usage) end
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

create or replace function public.knowledge_embed_finish(mark uuid,usage jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare charge private.chat_test_turns%rowtype; reported bigint; verified bigint;
begin
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    reported := private.ai_usage_tokens(usage,true);
    if usage->'singleAttempt'='true'::jsonb then verified := reported; end if;
    update private.chat_test_turns t set status=case when reported is not null then 'completed' else 'failed' end,
        actual_tokens=verified, estimated_usd=case when verified is not null then private.ai_usage_cost(usage) end
    where t.id=mark and t.operation='embedding' and t.status='pending' returning t.* into charge;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    -- Deleted parents do not undo reservations or generate orphan usage logs.
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
    select charge.organization_id,'internal_embedding',coalesce(reported,0),
        coalesce(usage,'{}'::jsonb)||jsonb_build_object('chatbotId',charge.chatbot_id,'reservedTokens',charge.reserved_tokens,'status',charge.status,'reservationId',mark)
    where exists(select 1 from public.organizations o where o.id=charge.organization_id);
end;
$$;

create or replace function public.knowledge_reserve(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid, job uuid,run uuid,
    amount integer, project_limit integer, mode text) returns uuid
language plpgsql security definer set search_path='' as $$
declare
    mark uuid; daily integer; j private.knowledge_jobs%rowtype; boundary timestamptz; moment timestamptz;
    chatbot_reserved bigint; project_reserved bigint;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if amount is null or amount not between 1 and 250000 or project_limit is null or project_limit not between 1 and 10000000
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
    select (b.configuration->'internalChat'->>'dailyTokens')::integer into daily from public.chatbots b
    where b.organization_id=tenant and b.website_id=site and b.id=bot and b.status<>'paused';
    if daily is null then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    moment := clock_timestamp();
    boundary := date_trunc('day',moment,'UTC');
    select q.chatbot_accounted,q.project_accounted into chatbot_reserved,project_reserved
    from private.ai_quota_totals(bot,boundary) q;
    if chatbot_reserved+amount>daily and project_reserved+amount>project_limit then
        raise exception 'knowledge_both_budgets_exhausted' using errcode='54000',
            detail=private.ai_quota_snapshot(bot,actor,daily,project_limit,boundary,amount)::text;
    elsif chatbot_reserved+amount>daily then
        raise exception 'knowledge_chatbot_budget_exhausted' using errcode='54000',
            detail=private.ai_quota_snapshot(bot,actor,daily,project_limit,boundary,amount)::text;
    elsif project_reserved+amount>project_limit then
        raise exception 'knowledge_project_budget_exhausted' using errcode='54000',
            detail=private.ai_quota_snapshot(bot,actor,daily,project_limit,boundary,amount)::text;
    elsif mode='embedding' and (select count(*) from private.chat_test_turns t where t.chatbot_id=bot and t.operation='embedding'
        and t.created_at>moment-interval '1 minute')>=12 then
        raise exception 'knowledge_embedding_rate_exhausted' using errcode='54000';
    end if;
    -- Non-chat rows share the existing durable budget ledger without affecting conversation leases.
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,status,reserved_tokens,operation)
    values(tenant,bot,'00000000-0000-0000-0000-000000000000',case when mode='context' then 'completed' else 'pending' end,amount,mode)
    returning id into mark;
    return mark;
end;
$$;

create function public.chat_test_reserve_context(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
    turn uuid, amount integer, project_limit integer) returns void
language plpgsql security definer set search_path='' as $$
declare mark uuid;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    if not exists(select 1 from private.chat_test_turns t
        where t.id=turn and t.conversation_id=thread and t.organization_id=tenant and t.chatbot_id=bot
          and t.status='pending' and t.operation='chat')
       or exists(select 1 from private.chat_test_turns t where t.parent_turn_id=turn) then
        raise exception 'chat_test_context_unavailable' using errcode='55P03';
    end if;
    -- This RPC validates the open conversation and performs the shared budget check.
    mark := public.knowledge_reserve(tenant,site,actor,bot,thread,null,null,amount,project_limit,'context');
    update private.chat_test_turns t set status='pending',parent_turn_id=turn where t.id=mark;
end;
$$;
revoke all on function public.chat_test_reserve_context(uuid,uuid,uuid,uuid,uuid,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.chat_test_reserve_context(uuid,uuid,uuid,uuid,uuid,uuid,integer,integer) to service_role;

create or replace function public.widget_begin(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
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
    if exists(select 1 from private.ai_quota_totals(bot,boundary) q
        where q.chatbot_accounted+held>(b.published_ai->>'dailyTokens')::integer
           or q.project_accounted+held>project_limit) then
        raise exception 'widget_budget' using errcode='54000';
    end if;
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,reserved_tokens)
        values(tenant,bot,sid,held) returning id into mark;
    insert into private.widget_messages(organization_id,session_id,role,content) values(tenant,sid,'user',message);
    return jsonb_build_object('turn',mark,'settings',settings,'business',business,'history',prior);
end;
$$;

create or replace function public.widget_finish(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    turn uuid,result text,answer text,usage jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare held integer; reported bigint; verified bigint;
begin
    if result is null or result not in ('completed','failed','cancelled','timeout') or
        (result='completed' and length(trim(coalesce(answer,''))) not between 1 and 16000) then raise exception 'widget_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
    perform private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    reported := private.ai_usage_tokens(usage,false);
    if usage->'singleAttempt'='true'::jsonb then verified := reported; end if;
    update private.chat_test_turns t set status=result, actual_tokens=verified,
        estimated_usd=case when verified is not null then private.ai_usage_cost(usage) end where t.id=turn and t.organization_id=tenant
        and t.chatbot_id=bot and t.conversation_id=sid and t.operation='chat' and t.status='pending' returning t.reserved_tokens into held;
    if not found then raise exception 'widget_scope' using errcode='P0002'; end if;
    perform private.ai_finish_context(turn,result,verified);
    if result='completed' then
        insert into private.widget_messages(organization_id,session_id,role,content,citations)
            values(tenant,sid,'assistant',answer,coalesce(usage->'citations','[]'::jsonb));
    end if;
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
        values(tenant,'development_widget',coalesce(reported,0),
            (coalesce(usage,'{}'::jsonb)-'citations')||jsonb_build_object('chatbotId',bot,'status',result,'reservedTokens',held,'live',uses_live,'reservationId',turn));
end;
$$;

create or replace function public.widget_reserve(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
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
    if exists(select 1 from private.ai_quota_totals(bot,boundary) q
        where q.chatbot_accounted+amount>(b.published_ai->>'dailyTokens')::integer
           or q.project_accounted+amount>project_limit)
       or (mode='embedding' and (select count(*) from private.chat_test_turns t where t.chatbot_id=bot
          and t.operation='embedding' and t.created_at>clock_timestamp()-interval '1 minute')>=12) then
        raise exception 'widget_budget' using errcode='54000';
    end if;
    if mode='context' and exists(select 1 from private.chat_test_turns t where t.parent_turn_id=turn) then
        raise exception 'widget_busy' using errcode='55P03';
    end if;
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,status,reserved_tokens,operation,parent_turn_id)
    values(tenant,bot,'00000000-0000-0000-0000-000000000000','pending',amount,mode,
        case when mode='context' then turn end) returning id into mark;
    return mark;
end;
$$;
