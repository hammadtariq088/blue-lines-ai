create index support_usage_tenant_date on private.chat_test_turns(organization_id,created_at,chatbot_id);
create index support_usage_reservation on public.usage_logs(organization_id,(metadata->>'reservationId'))
    where metadata ? 'reservationId';
alter table public.messages alter column created_at set default clock_timestamp();

create function public.support_analytics(tenant uuid, filters jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare first_day date := (filters->>'from')::date; last_day date := (filters->>'to')::date;
    start_at timestamptz := first_day::timestamp at time zone 'UTC';
    end_at timestamptz := (last_day+1)::timestamp at time zone 'UTC';
    site uuid := (filters->>'website')::uuid; bot uuid := (filters->>'bot')::uuid; data jsonb;
begin
    if not private.support_member(tenant) then raise exception 'support_denied' using errcode='42501'; end if;
    if first_day is null or last_day is null or last_day-first_day not between 0 and 365 then
        raise exception 'support_dates' using errcode='22023';
    end if;
    with bots as (
        select b.id,b.name,w.id as site_id,w.name as site_name from public.chatbots b
        join public.websites w on w.organization_id=b.organization_id and w.id=b.website_id
        where b.organization_id=tenant and (site is null or b.website_id=site) and (bot is null or b.id=bot)
    ), threads as (
        select c.id,c.handling,c.status,c.handover_at,c.created_at,c.chatbot_id from public.conversations c
        join bots b on b.id=c.chatbot_id where c.organization_id=tenant and c.channel='widget'
            and c.created_at>=start_at and c.created_at<end_at
    ), messages as (
        select m.id,m.role,m.created_at,m.fallback,m.reply_to,m.conversation_id
        from public.messages m join public.conversations c on c.organization_id=m.organization_id and c.id=m.conversation_id
        join bots b on b.id=c.chatbot_id where m.organization_id=tenant and c.channel='widget'
            and m.role in ('user','assistant','agent') and m.created_at>=start_at and m.created_at<end_at
    ), leads as (
        select l.stage,l.created_at,l.conversation_id from public.leads l
        where l.organization_id=tenant and l.source='website_widget' and (site is null or l.website_id=site)
            and (bot is null or l.chatbot_id=bot) and l.created_at>=start_at and l.created_at<end_at
    ), latency as (
        select distinct on (m.reply_to) m.created_at,extract(epoch from m.created_at-p.created_at) as seconds
        from messages m join public.messages p on p.organization_id=tenant and p.id=m.reply_to
            and p.conversation_id=m.conversation_id and p.role='user' and m.created_at>=p.created_at
        where m.role in ('assistant','agent') and not exists(
            select 1 from public.messages earlier where earlier.organization_id=tenant
                and earlier.conversation_id=m.conversation_id and earlier.reply_to=m.reply_to and earlier.created_at<start_at
        ) order by m.reply_to,m.created_at,m.id
    ), totals as (
        select (select count(*) from threads) as conversations,(select count(*) from messages) as messages,
            (select count(*) from messages where role='assistant') as ai,
            (select count(*) from messages where role='agent') as human,
            (select count(*) from threads where status in ('open','pending')) as active,
            (select count(*) from threads where status='resolved') as resolved,
            (select count(*) from threads where handover_at is not null) as handovers,
            (select count(*) from threads where handling='ai') as ai_handling,
            (select count(*) from threads where handling='human') as human_handling,
            (select count(*) from threads where handling='requested') as waiting,
            (select count(*) from leads) as leads,
            (select count(*) from leads where stage in ('qualified','proposal_sent','negotiation','converted')) as qualified,
            (select count(*) from leads where stage='converted') as converted,
            (select count(*) from threads c join public.leads l on l.organization_id=tenant and l.conversation_id=c.id
                and l.source='website_widget') as captured_threads,
            (select count(*) from messages where fallback is true) as fallbacks,
            (select count(*) from messages where fallback is not null) as measured_answers
    ), days as (
        select first_day+g as day from generate_series(0,last_day-first_day) g
    ), daily_events as (
        select (created_at at time zone 'UTC')::date as day,1 as c,0 as m,0 as l,0 as f,null::numeric as seconds from threads
        union all select (created_at at time zone 'UTC')::date,0,1,0,(fallback is true)::int,null from messages
        union all select (created_at at time zone 'UTC')::date,0,0,1,0,null from leads
        union all select (created_at at time zone 'UTC')::date,0,0,0,0,seconds from latency
    ), daily as (
        select d.day,coalesce(sum(e.c),0) as conversations,coalesce(sum(e.m),0) as messages,
            coalesce(sum(e.l),0) as leads,coalesce(sum(e.f),0) as fallbacks,round(avg(e.seconds),2) as seconds
        from days d left join daily_events e on e.day=d.day group by d.day
    )
    select jsonb_build_object(
        'totals',to_jsonb(t)||jsonb_build_object('visitors',t.conversations,
            'capture_rate',round(t.captured_threads::numeric/nullif(t.conversations,0),4),
            'conversion_rate',round(t.converted::numeric/nullif(t.leads,0),4),
            'handover_rate',round(t.handovers::numeric/nullif(t.conversations,0),4),
            'fallback_rate',round(t.fallbacks::numeric/nullif(t.measured_answers,0),4)),
        'latency',(select jsonb_build_object('samples',count(*),'average',round(avg(seconds),2),
            'p50',percentile_cont(0.5) within group(order by seconds),'p95',percentile_cont(0.95) within group(order by seconds)) from latency),
        'daily',(select jsonb_agg(to_jsonb(d) order by d.day) from daily d),
        'websites',(select coalesce(jsonb_agg(to_jsonb(x) order by x.count desc,x.name),'[]') from (
            select b.site_id as id,b.site_name as name,count(c.id) from bots b join threads c on c.chatbot_id=b.id
            group by b.site_id,b.site_name order by count(c.id) desc,b.site_id limit 100) x),
        'chatbots',(select coalesce(jsonb_agg(to_jsonb(x) order by x.count desc,x.name),'[]') from (
            select b.id,b.name,count(c.id),count(*) filter(where c.status='resolved') as resolved,
                count(*) filter(where c.handover_at is not null) as handovers
            from bots b join threads c on c.chatbot_id=b.id group by b.id,b.name order by count(c.id) desc,b.id limit 100) x),
        'pipeline',(select coalesce(jsonb_object_agg(x.stage,x.count),'{}') from (select stage,count(*) from leads group by stage) x)
    ) into data from totals t;
    return data;
end;
$$;

create function public.support_usage(tenant uuid,filters jsonb) returns jsonb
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
        select t.created_at,t.operation,t.actual_tokens,t.reserved_tokens,t.status,t.estimated_usd,t.chatbot_id,
            b.website_id,b.website_name,b.name, verified.metadata
        from private.chat_test_turns t join bots b on b.id=t.chatbot_id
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
            coalesce(sum(actual_tokens) filter(where operation='embedding'),0) as embeddings,
            coalesce(sum(actual_tokens) filter(where operation='chat' and metadata is null),0) as unsplit,
            coalesce(sum(reserved_tokens) filter(where actual_tokens is null and status<>'pending'),0) as conservative,
            coalesce(sum(reserved_tokens) filter(where status='pending'),0) as pending,
            coalesce(sum(coalesce(actual_tokens,reserved_tokens)),0) as accounted,
            sum(estimated_usd) as estimated_usd
        from ledger group by grouping sets ((), ((created_at at time zone 'UTC')::date),
            (to_char(created_at at time zone 'UTC','YYYY-MM')), (website_id,website_name), (chatbot_id,name))
    ), quota as (
        select b.id,b.name,b.published_budget,b.private_budget,
            coalesce(sum(coalesce(t.actual_tokens,t.reserved_tokens)),0) as accounted,
            coalesce(sum(t.reserved_tokens) filter(where t.status='pending'),0) as pending
        from bots b left join private.chat_test_turns t on t.organization_id=tenant and t.chatbot_id=b.id
            and (t.created_at>=today_at or t.status='pending')
        group by b.id,b.name,b.published_budget,b.private_budget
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

revoke all on function public.support_analytics(uuid,jsonb),public.support_usage(uuid,jsonb) from public,anon,service_role;
grant execute on function public.support_analytics(uuid,jsonb),public.support_usage(uuid,jsonb) to authenticated;

-- Feature-specific readiness keeps older migrations compatible with disabled flags.
create function public.support_readiness() returns boolean
language sql stable set search_path='' as $$ select true $$;
revoke all on function public.support_readiness() from public;
grant execute on function public.support_readiness() to anon,authenticated;
