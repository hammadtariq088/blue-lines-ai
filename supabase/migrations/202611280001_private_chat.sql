-- Internal testing only. Existing conversations remain untouched.
alter table public.conversations add column internal_user_id uuid references auth.users(id) on delete cascade;
create index internal_conversation_lookup on public.conversations(organization_id, chatbot_id, internal_user_id, created_at desc)
where internal_user_id is not null;
create index internal_message_history_lookup on public.messages(organization_id, conversation_id, created_at desc, id desc);

-- Keep private test transcripts visible only to their creator within the tenant.
create policy internal_conversations_owner on public.conversations as restrictive for select to authenticated
using (internal_user_id is null or internal_user_id = (select auth.uid()));
create policy internal_messages_owner on public.messages as restrictive for select to authenticated
using (exists (select 1 from public.conversations c where c.id = messages.conversation_id and c.organization_id = messages.organization_id));

-- Instructions and approved business facts are server-only.
revoke select on public.chatbots from authenticated;
grant select(id, organization_id, website_id, name, status, created_at) on public.chatbots to authenticated;

create table private.chat_test_turns (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    chatbot_id uuid not null,
    conversation_id uuid not null,
    status text not null default 'pending' check (status in ('pending','completed','failed','cancelled','timeout')),
    reserved_tokens integer not null check (reserved_tokens > 0),
    created_at timestamptz not null default clock_timestamp(),
    -- Preserve metering for the whole budget window even when an organization,
    -- conversation, or chatbot is deleted. This table contains no message content.
    unique(id, organization_id)
);
alter table private.chat_test_turns enable row level security;
revoke all on private.chat_test_turns from public, anon, authenticated;
create index chat_test_turns_bot_time_idx on private.chat_test_turns(chatbot_id, created_at desc);
create index chat_test_turns_conversation_time_idx on private.chat_test_turns(conversation_id, created_at desc);
create index chat_test_turns_time_idx on private.chat_test_turns(created_at desc);

create function private.assert_chat_test_scope(tenant uuid, site uuid, actor uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
    if not exists (
        select 1 from public.organization_members m
        join public.websites w on w.organization_id = m.organization_id
        where m.organization_id = tenant and w.id = site and m.user_id = actor
          and m.role in ('organization_owner', 'organization_admin')
    ) then
        raise exception 'chat_test_forbidden' using errcode = '42501';
    end if;
end;
$$;
revoke all on function private.assert_chat_test_scope(uuid,uuid,uuid) from public, anon, authenticated;

-- The API authenticates the actor and authorizes the URL before invoking these
-- service-only RPCs. Every RPC rechecks the actor and the org/site/bot relation.
create function public.chat_test_manage(tenant uuid, site uuid, actor uuid, operation text,
    bot uuid, thread uuid, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
    perform private.assert_chat_test_scope(tenant, site, actor);
    if operation in ('create_bot','configure_bot') then
        if length(trim(coalesce(payload->>'name',''))) not between 2 and 120
           or length(coalesce(payload->>'instructions','')) > 3000
           or length(coalesce(payload->>'contact','')) > 240
           or (payload->>'dailyTokens')::integer not between 1000 and 1000000
           or (payload->>'requestsPerMinute')::integer not between 1 and 10
           or payload->>'dailyTokens' is null or payload->>'requestsPerMinute' is null then
            raise exception 'chat_test_invalid' using errcode = '22023';
        end if;
        if operation = 'create_bot' then
            insert into public.chatbots as b (organization_id,website_id,name,configuration)
            values (tenant,site,trim(payload->>'name'),jsonb_build_object('internalChat',payload - 'name'))
            returning jsonb_build_object('id',b.id,'name',b.name,'status',b.status) into result;
        else
            update public.chatbots b set name = trim(payload->>'name'),
                configuration = jsonb_set(case when jsonb_typeof(b.configuration)='object' then b.configuration else '{}'::jsonb end,
                    '{internalChat}',payload - 'name',true)
            where b.organization_id = tenant and b.website_id = site and b.id = bot and b.status <> 'paused'
            returning jsonb_build_object('id',b.id,'name',b.name,'status',b.status) into result;
        end if;
    else
        if not exists(select 1 from public.chatbots b where b.organization_id=tenant and b.website_id=site and b.id=bot) then
            raise exception 'chat_test_not_found' using errcode = 'P0002';
        end if;
        if operation = 'create_thread' then
            perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || bot::text, 0));
            if (select count(*) from public.conversations c where c.organization_id=tenant and c.chatbot_id=bot and c.internal_user_id=actor and c.status='open') >= 20 then
                raise exception 'chat_test_thread_limit' using errcode = '54000';
            end if;
            insert into public.conversations as c (organization_id,chatbot_id,internal_user_id)
            values (tenant,bot,actor)
            returning jsonb_build_object('id',c.id,'status',c.status,'created_at',c.created_at) into result;
        elsif operation = 'close_thread' then
            perform pg_advisory_xact_lock(hashtextextended(thread::text, 0));
            update public.conversations c set status='closed'
            where c.organization_id=tenant and c.chatbot_id=bot and c.id=thread and c.internal_user_id=actor
            returning jsonb_build_object('id',c.id,'status',c.status) into result;
        else
            raise exception 'chat_test_invalid' using errcode = '22023';
        end if;
    end if;
    if result is null then raise exception 'chat_test_not_found' using errcode = 'P0002'; end if;
    return result;
end;
$$;

create function public.chat_test_begin(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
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
       or (select count(*) from private.chat_test_turns t where t.chatbot_id=bot and t.created_at > now_at - interval '1 minute') >= rpm then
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

create function public.chat_test_finish(tenant uuid, site uuid, actor uuid, bot uuid, thread uuid,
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
        insert into public.messages(organization_id,conversation_id,role,content) values(tenant,thread,'assistant',answer);
    end if;
    insert into public.usage_logs(organization_id,event_type,quantity,metadata)
    values (tenant,'internal_chat',coalesce((usage->>'inputTokens')::bigint+(usage->>'outputTokens')::bigint,0),
            coalesce(usage,'{}'::jsonb) || jsonb_build_object('chatbotId',bot,'status',result,'reservedTokens',reserved));
end;
$$;

revoke all on function public.chat_test_manage(uuid,uuid,uuid,text,uuid,uuid,jsonb) from public, anon, authenticated;
revoke all on function public.chat_test_begin(uuid,uuid,uuid,uuid,uuid,text,integer,integer) from public, anon, authenticated;
revoke all on function public.chat_test_finish(uuid,uuid,uuid,uuid,uuid,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.chat_test_manage(uuid,uuid,uuid,text,uuid,uuid,jsonb) to service_role;
grant execute on function public.chat_test_begin(uuid,uuid,uuid,uuid,uuid,text,integer,integer) to service_role;
grant execute on function public.chat_test_finish(uuid,uuid,uuid,uuid,uuid,uuid,text,text,jsonb) to service_role;
