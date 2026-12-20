alter table private.widget_sessions add column woo_analytics_consent boolean not null default false;

create table private.woo_activity (
    organization_id uuid not null, website_id uuid not null, connection_id uuid not null, chatbot_id uuid not null,
    session_id uuid not null, turn_id uuid not null, searched boolean not null, product_ids bigint[] not null,
    displayed boolean not null default false, clicked bigint[] not null default '{}', added bigint[] not null default '{}',
    checkout_offered boolean not null default false, checkout_clicked boolean not null default false,
    created_at timestamptz not null default clock_timestamp(),
    primary key (organization_id,website_id,connection_id,chatbot_id,session_id,turn_id),
    foreign key(organization_id,website_id,connection_id) references private.woo_connections(organization_id,website_id,id) on delete cascade,
    foreign key(organization_id,website_id,chatbot_id) references public.chatbots(organization_id,website_id,id) on delete cascade,
    foreign key(organization_id,session_id) references private.widget_sessions(organization_id,id) on delete cascade,
    check (cardinality(product_ids)<=3 and clicked<@product_ids and added<@product_ids)
);
create index woo_activity_report_idx on private.woo_activity(organization_id,website_id,created_at);
alter table private.woo_activity enable row level security;
revoke all on private.woo_activity from public,anon,authenticated,service_role;

create function public.woo_activity(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,operation text,payload jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare store uuid; opted_in boolean; turn uuid; product bigint;
begin
    if not uses_live then return false; end if;
    perform private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    select id into store from private.woo_connections
      where (organization_id,website_id,chatbot_id,origin)=(tenant,site,bot,request_origin);
    if not found then return false; end if;
    select woo_analytics_consent into opted_in from private.widget_sessions
      where (organization_id,website_id,chatbot_id,id)=(tenant,site,bot,sid) for update;
    if operation='consent' then
        opted_in := payload->'enabled'='true'::jsonb;
        update private.widget_sessions set woo_analytics_consent=opted_in
          where (organization_id,website_id,chatbot_id,id)=(tenant,site,bot,sid);
        if not opted_in then delete from private.woo_activity where (organization_id,website_id,chatbot_id,session_id)=(tenant,site,bot,sid); end if;
        return opted_in;
    elsif operation='preference' then return opted_in;
    end if;
    if not opted_in then return false; end if;
    turn := (payload->>'turn')::uuid;
    if operation='reply' then
        if not exists(select 1 from private.chat_test_turns t where (t.organization_id,t.chatbot_id,t.conversation_id,t.id)
            =(tenant,bot,sid,turn) and t.operation='chat' and t.status='completed') then return false; end if;
        insert into private.woo_activity(organization_id,website_id,connection_id,chatbot_id,session_id,turn_id,searched,product_ids,checkout_offered)
        values(tenant,site,store,bot,sid,turn,(payload->>'searched')::boolean,
            array(select distinct value::bigint from jsonb_array_elements_text(payload->'products')),(payload->>'checkout')::boolean)
        on conflict do nothing;
        return true;
    end if;
    perform private.widget_charge('woo-events:'||sid::text,date_trunc('minute',clock_timestamp()),30);
    product := (payload->>'product')::bigint;
    update private.woo_activity a set
        displayed=a.displayed or (operation='display' and cardinality(a.product_ids)>0),
        clicked=case when operation='click' and product=any(a.product_ids) and not product=any(a.clicked) then array_append(a.clicked,product) else a.clicked end,
        added=case when operation='add' and product=any(a.product_ids) and not product=any(a.added) then array_append(a.added,product) else a.added end,
        checkout_clicked=a.checkout_clicked or (operation='checkout' and a.checkout_offered)
    where (a.organization_id,a.website_id,a.connection_id,a.chatbot_id,a.session_id,a.turn_id)=(tenant,site,store,bot,sid,turn)
      and a.created_at>clock_timestamp()-interval '10 minutes';
    return found;
end;
$$;

create function public.woo_analytics(tenant uuid, site uuid, bot uuid, from_day date, through_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
    if not private.has_org_role(tenant,array['organization_owner','organization_admin']::public.organization_role[]) then
        raise exception 'woo_forbidden' using errcode='42501';
    end if;
    if from_day is null or through_day is null or through_day-from_day not between 0 and 365 then
        raise exception 'woo_range' using errcode='22023';
    end if;
    if not exists(select 1 from private.woo_connections c where c.organization_id=tenant
        and (site is null or c.website_id=site)) then return null; end if;
    with selected as (
        select a.* from private.woo_activity a where a.organization_id=tenant and (site is null or a.website_id=site)
           and (bot is null or a.chatbot_id=bot) and a.created_at>=from_day::timestamp at time zone 'UTC'
           and a.created_at<(through_day+1)::timestamp at time zone 'UTC'
    )
    select jsonb_build_object(
        'conversations',count(distinct session_id) filter(where searched),
        'searches',count(*) filter(where searched),
        'recommendations',count(*) filter(where displayed),
        'impressions',coalesce(sum(cardinality(product_ids)) filter(where displayed),0),
        'clicks',coalesce(sum(cardinality(clicked)),0),
        'cartAdditions',coalesce(sum(cardinality(added)),0),
        'checkoutClicks',count(*) filter(where checkout_clicked),
        'leads',(select count(distinct l.id) from public.leads l join selected s
            on (l.organization_id,l.website_id,l.chatbot_id,l.conversation_id)=(s.organization_id,s.website_id,s.chatbot_id,s.session_id)
            where s.searched and l.consent_at is not null and l.created_at>=s.created_at and l.created_at<=s.created_at+interval '24 hours'),
        'verifiedOrders',null,'verifiedRevenue',null
    ) into result from selected;
    return result;
end;
$$;
revoke all on function public.woo_activity(uuid,uuid,uuid,uuid,text,boolean,text,jsonb),public.woo_analytics(uuid,uuid,uuid,date,date)
    from public,anon,authenticated,service_role;
grant execute on function public.woo_activity(uuid,uuid,uuid,uuid,text,boolean,text,jsonb) to service_role;
grant execute on function public.woo_analytics(uuid,uuid,uuid,date,date) to authenticated;

create function public.woo_readiness() returns boolean language sql stable security definer set search_path='' as $$
    select to_regclass('private.woo_activity') is not null and to_regclass('private.woo_jobs') is not null;
$$;
revoke all on function public.woo_readiness() from public,anon,authenticated,service_role;
grant execute on function public.woo_readiness() to anon,authenticated,service_role;
