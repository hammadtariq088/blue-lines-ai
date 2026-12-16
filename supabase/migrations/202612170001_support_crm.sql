-- Conversation support uses existing tenant transcripts. The widget bridge is enabled by the API.
alter table public.conversations drop constraint conversations_status_check;
alter table public.conversations
    add check (status in ('open','pending','resolved','closed')),
    add column channel text not null default 'legacy' check (channel in ('legacy','widget')),
    add column handling text not null default 'ai' check (handling in ('ai','requested','human')),
    add column handling_revision bigint not null default 0,
    add column assigned_to uuid,
    add column tags text[] not null default '{}',
    add column last_activity_at timestamptz,
    add column handover_at timestamptz,
    add column session_id uuid unique,
    add constraint support_conversation_member foreign key (organization_id,assigned_to)
        references public.organization_members(organization_id,user_id) on delete set null (assigned_to),
    add constraint support_channel check (channel <> 'widget' or (internal_user_id is null and session_id = id)),
    add unique (organization_id,chatbot_id,id);
create index support_inbox_activity on public.conversations(organization_id,last_activity_at desc,id)
    where channel='widget';
create index support_inbox_date on public.conversations(organization_id,chatbot_id,created_at)
    where channel='widget';

alter table private.chat_test_turns add column support_revision bigint;

alter table public.messages
    add column delivery_id uuid,
    add column reply_to uuid,
    add column fallback boolean,
    add constraint support_reply_to foreign key (organization_id,reply_to) references public.messages(organization_id,id)
        on delete set null (reply_to);
-- The existing private chat migration sequence already adds citations to messages.
create unique index support_message_delivery on public.messages(organization_id,conversation_id,delivery_id) where delivery_id is not null;

alter table public.chatbots add column support_lead_form jsonb, add column support_form_revision uuid;

alter table public.leads drop constraint leads_organization_id_conversation_id_fkey;
alter table public.leads
    add column chatbot_id uuid,
    add column source text not null default 'legacy' check (source in ('legacy','website_widget')),
    add column stage text not null default 'new' check (stage in ('new','contacted','qualified','proposal_sent','negotiation','converted','lost')),
    add column priority text not null default 'medium' check (priority in ('low','medium','high','urgent')),
    add column fields jsonb not null default '{}',
    add column consent_at timestamptz,
    add column consent_disclosure text,
    add column request_id uuid,
    add column assigned_to uuid,
    add column tags text[] not null default '{}',
    add column follow_up_at timestamptz,
    add column updated_at timestamptz not null default now(),
    add constraint support_lead_conversation foreign key (organization_id,conversation_id)
        references public.conversations(organization_id,id) on delete set null (conversation_id),
    add constraint support_lead_thread foreign key (organization_id,chatbot_id,conversation_id)
        references public.conversations(organization_id,chatbot_id,id),
    add constraint support_lead_bot foreign key (organization_id,website_id,chatbot_id)
        references public.chatbots(organization_id,website_id,id) on delete cascade,
    add constraint support_lead_member foreign key (organization_id,assigned_to)
        references public.organization_members(organization_id,user_id) on delete set null (assigned_to),
    add constraint support_lead_consent check (source='legacy' or
        (chatbot_id is not null and consent_at is not null and consent_disclosure is not null));
create unique index support_lead_per_session on public.leads(organization_id,conversation_id)
    where source='website_widget';
create index support_lead_pipeline on public.leads(organization_id,stage,created_at desc,id);
create index support_lead_due on public.leads(organization_id,assigned_to,follow_up_at) where follow_up_at is not null;

create table public.support_activity (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    conversation_id uuid, lead_id uuid, actor_id uuid references public.profiles(id) on delete set null,
    kind text not null, detail jsonb not null default '{}', created_at timestamptz not null default clock_timestamp(),
    check (num_nonnulls(conversation_id,lead_id)=1),
    foreign key (organization_id,conversation_id) references public.conversations(organization_id,id) on delete cascade,
    foreign key (organization_id,lead_id) references public.leads(organization_id,id) on delete cascade
);
create index support_activity_conversation on public.support_activity(organization_id,conversation_id,created_at desc);
create index support_activity_lead on public.support_activity(organization_id,lead_id,created_at desc);

create table private.support_read (
    organization_id uuid not null, conversation_id uuid not null, user_id uuid not null, read_at timestamptz not null,
    primary key (organization_id,conversation_id,user_id),
    foreign key (organization_id,conversation_id) references public.conversations(organization_id,id) on delete cascade,
    foreign key (organization_id,user_id) references public.organization_members(organization_id,user_id) on delete cascade
);

create table private.support_notifications (
    id uuid primary key default gen_random_uuid(), organization_id uuid not null, user_id uuid not null,
    kind text not null, resource_id uuid not null, episode text not null default '',
    created_at timestamptz not null default clock_timestamp(), read_at timestamptz,
    foreign key (organization_id,user_id) references public.organization_members(organization_id,user_id) on delete cascade,
    unique (organization_id,user_id,kind,resource_id,episode)
);
create index support_notifications_recent on private.support_notifications(organization_id,user_id,created_at desc);
create table private.support_preferences (
    organization_id uuid not null, user_id uuid not null, kind text not null, enabled boolean not null,
    primary key (organization_id,user_id,kind),
    foreign key (organization_id,user_id) references public.organization_members(organization_id,user_id) on delete cascade
);
alter table public.support_activity enable row level security;
alter table private.support_read enable row level security;
alter table private.support_notifications enable row level security;
alter table private.support_preferences enable row level security;
revoke all on public.support_activity,private.support_read,private.support_notifications,private.support_preferences from public,anon,authenticated;

create function private.support_member(tenant uuid, admin_only boolean default false) returns boolean
language sql stable security definer set search_path='' as $$
    select exists(select 1 from public.organization_members m where m.organization_id=tenant and m.user_id=(select auth.uid())
        and (not admin_only or m.role in ('organization_owner','organization_admin')));
$$;
revoke all on function private.support_member(uuid,boolean) from public,anon;
grant execute on function private.support_member(uuid,boolean) to authenticated;

create policy support_conversation_privacy on public.conversations as restrictive for select to authenticated
    using (channel <> 'widget' or private.support_member(organization_id));
create policy support_lead_privacy on public.leads as restrictive for select to authenticated
    using (private.support_member(organization_id));

create function private.support_notify(tenant uuid, event_kind text, resource uuid, target uuid default null,
    event_episode text default '', renew boolean default false) returns void
language sql set search_path='' as $$
    insert into private.support_notifications as n(organization_id,user_id,kind,resource_id,episode)
    select m.organization_id,m.user_id,event_kind,resource,event_episode from public.organization_members m
    left join private.support_preferences p on p.organization_id=m.organization_id and p.user_id=m.user_id and p.kind=event_kind
    where m.organization_id=tenant and (target is null or m.user_id=target) and coalesce(p.enabled,true)
        and (event_kind not in ('usage_limit','knowledge_failure') or m.role in ('organization_owner','organization_admin'))
    order by m.user_id
    on conflict (organization_id,user_id,kind,resource_id,episode) do update
    set read_at=null,created_at=excluded.created_at where renew and n.read_at is not null;
$$;

create function private.support_activity_event(tenant uuid, thread uuid, lead uuid, kind text, detail jsonb default '{}') returns void
language sql set search_path='' as $$
    insert into public.support_activity(organization_id,conversation_id,lead_id,actor_id,kind,detail)
    values (tenant,thread,lead,auth.uid(),kind,detail);
$$;

create function private.support_message_activity() returns trigger language plpgsql security definer set search_path='' as $$
declare assignee uuid;
begin
    update public.conversations c set last_activity_at=greatest(c.last_activity_at,new.created_at)
    where c.organization_id=new.organization_id and c.id=new.conversation_id and c.channel='widget'
    returning c.assigned_to into assignee;
    if found and new.role='user' then
        perform private.support_notify(new.organization_id,'customer_message',new.conversation_id,assignee,'',true);
    end if;
    return new;
end;
$$;
create trigger support_message_activity after insert on public.messages
    for each row execute function private.support_message_activity();

create function private.support_mirror_widget() returns trigger language plpgsql security definer set search_path='' as $$
begin
    if exists(select 1 from public.conversations c where c.organization_id=new.organization_id and c.session_id=new.session_id) then
        insert into public.messages(id,organization_id,conversation_id,role,content,citations,created_at)
        values (new.id,new.organization_id,new.session_id,new.role,new.content,new.citations,new.created_at);
    end if;
    return new;
end;
$$;
create trigger support_mirror_widget after insert on private.widget_messages
    for each row execute function private.support_mirror_widget();

create function private.support_thread(sid uuid, tenant uuid, bot uuid) returns public.conversations
language plpgsql set search_path='' as $$
declare c public.conversations%rowtype;
begin
    insert into public.conversations(id,organization_id,chatbot_id,channel,session_id,last_activity_at)
    values (sid,tenant,bot,'widget',sid,clock_timestamp()) on conflict (id) do nothing;
    select * into c from public.conversations t where t.id=sid and t.organization_id=tenant and
        t.chatbot_id=bot and t.channel='widget' and t.session_id=sid;
    if not found then raise exception 'support_scope' using errcode='P0002'; end if;
    return c;
end;
$$;

create function private.support_valid_fields(f jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare k text; v jsonb; s text; cap integer;
begin
    if jsonb_typeof(f) is distinct from 'object' or length(f::text)>5000 then return false; end if;
    for k,v in select key,value from jsonb_each(f) loop
        if jsonb_typeof(v)<>'string' then return false; end if;
        s := v#>>'{}';
        cap := case k when 'fullName' then 120 when 'email' then 254 when 'phone' then 40 when 'whatsapp' then 40
            when 'company' then 120 when 'website' then 500 when 'country' then 100 when 'service' then 160
            when 'description' then 1800 when 'budget' then 100 when 'contactMethod' then 8 when 'followUpTime' then 120 else 0 end;
        if length(trim(s)) not between 1 and cap
            or (k='email' and s !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
            or (k in ('phone','whatsapp') and s !~ '^\+?[0-9][0-9 ().-]{5,38}$')
            or (k='website' and s !~ '^https?://[^[:space:]]+$')
            or (k='contactMethod' and s not in ('email','phone','whatsapp')) then return false; end if;
    end loop;
    return true;
end;
$$;

-- An expired or revoked visitor session cannot leave a live turn able to publish.
create function private.support_cancel_turns(tenant uuid, bot uuid, thread uuid) returns void
language plpgsql set search_path='' as $$
declare mark uuid;
begin
    for mark in update private.chat_test_turns t set status='cancelled'
        where t.organization_id=tenant and t.chatbot_id=bot and t.conversation_id=thread
        and t.operation='chat' and t.status='pending' returning t.id loop
        perform private.ai_finish_context(mark,'cancelled',null);
    end loop;
end;
$$;

-- Visitor entry point. The existing signed session, publication and exact-origin checks
-- run before entry. Every write is fenced by the session advisory lock.
create function public.support_widget(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    operation text,payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; c public.conversations%rowtype; f jsonb; form jsonb; existing uuid; reply uuid;
    result jsonb; field_config jsonb; k text; lead_id uuid; state text; current_reply uuid; created_thread boolean := false;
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
            if SQLERRM='widget_budget' then
                perform private.support_notify(tenant,'usage_limit',bot,null,(clock_timestamp() at time zone 'UTC')::date::text);
            end if;
            if created_thread and not exists(select 1 from public.messages m where m.organization_id=tenant and m.conversation_id=sid) then
                delete from public.conversations where organization_id=tenant and id=sid;
            end if;
            return jsonb_build_object('limit',true);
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
revoke all on function public.support_widget(uuid,uuid,uuid,uuid,text,boolean,text,jsonb) from public,anon,authenticated;
grant execute on function public.support_widget(uuid,uuid,uuid,uuid,text,boolean,text,jsonb) to service_role;

-- Staff operations always run under the caller's verified Supabase identity.
create function private.support_tags(payload jsonb) returns text[]
language plpgsql immutable set search_path='' as $$
begin
    if jsonb_typeof(payload) is distinct from 'array' or jsonb_array_length(payload)>12
        or exists(select 1 from jsonb_array_elements(payload) v
            where jsonb_typeof(v)<>'string' or length(trim(v#>>'{}')) not between 1 and 40) then
        raise exception 'support_tags' using errcode='22023';
    end if;
    return array(select distinct trim(value) from jsonb_array_elements_text(payload));
end;
$$;

create function private.support_activity_json(tenant uuid, thread uuid, lead uuid) returns jsonb
language sql stable set search_path='' as $$
    select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc,a.id desc),'[]') from (
        select e.id,e.kind,e.detail,e.actor_id,e.created_at from public.support_activity e
        where e.organization_id=tenant and ((thread is not null and e.conversation_id=thread)
            or (lead is not null and e.lead_id=lead)) order by e.created_at desc,e.id desc limit 100
    ) a;
$$;

create function public.support_conversation(tenant uuid, thread uuid, operation text, payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare c public.conversations%rowtype; admin boolean; actor uuid := auth.uid(); target uuid; reply uuid; read_through timestamptz;
    action text := payload->>'action'; next_status text; page_offset integer := coalesce((payload->>'page')::integer,0)*40;
    messages jsonb; related jsonb; bot_name text; site_id uuid; site_name text;
begin
    if not private.support_member(tenant) then raise exception 'support_denied' using errcode='42501'; end if;
    if operation='write' then perform pg_advisory_xact_lock(hashtextextended(thread::text,0)); end if;
    select t.* into c from public.conversations t join public.chatbots b on b.organization_id=t.organization_id and b.id=t.chatbot_id
    where t.organization_id=tenant and t.id=thread and (t.channel='widget' or t.internal_user_id=actor)
        and (payload->>'website' is null or b.website_id=(payload->>'website')::uuid)
        and (payload->>'bot' is null or b.id=(payload->>'bot')::uuid);
    if not found then raise exception 'support_scope' using errcode='P0002'; end if;
    if operation in ('read','export') then
        if operation='export' and (c.channel<>'widget' or not private.support_member(tenant,true)) then
            raise exception 'support_denied' using errcode='42501';
        end if;
        select b.name,w.id,w.name into bot_name,site_id,site_name from public.chatbots b
        join public.websites w on w.organization_id=b.organization_id and w.id=b.website_id
        where b.organization_id=tenant and b.id=c.chatbot_id;
        select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at,x.id),'[]') into messages from (
            select m.id,m.role,m.content,m.citations,m.created_at, 'persisted' as delivery
            from public.messages m where m.organization_id=tenant and m.conversation_id=thread
            order by m.created_at desc,m.id desc
            limit case when operation='export' then 5001 else 40 end offset case when operation='export' then 0 else page_offset end
        ) x;
        if operation='export' and jsonb_array_length(messages)>5000 then
            raise exception 'support_export_limit' using errcode='54000';
        end if;
        select jsonb_build_object('id',l.id,'name',l.name,'email',l.email,'fields',l.fields) into related
        from public.leads l where l.organization_id=tenant and l.conversation_id=thread and l.source='website_widget';
        return jsonb_build_object('id',c.id,'channel',case when c.internal_user_id is not null then 'test' else 'customer' end,
            'status',c.status,'handling',c.handling,'assigned_to',c.assigned_to,'chatbot_id',c.chatbot_id,'bot_name',bot_name,
            'website_id',site_id,'site_name',site_name,'created_at',c.created_at,'last_activity_at',c.last_activity_at,
            'handover_at',c.handover_at,'tags',c.tags,'messages',messages,'lead',related,
            'streaming',c.channel='widget' and c.handling='ai' and c.status in ('open','pending') and exists(
                select 1 from private.chat_test_turns t where t.organization_id=tenant and t.chatbot_id=c.chatbot_id
                and t.conversation_id=thread and t.operation='chat' and t.status='pending' and t.created_at>clock_timestamp()-interval '90 seconds'),
            'activity',private.support_activity_json(tenant,thread,null));
    end if;
    if operation<>'write' or c.channel<>'widget' then raise exception 'support_denied' using errcode='42501'; end if;
    admin := private.support_member(tenant,true);
    if action='read' then
        select m.created_at into read_through from public.messages m where m.organization_id=tenant
            and m.conversation_id=thread and m.id=(payload->>'upTo')::uuid;
        if not found then raise exception 'support_scope' using errcode='P0002'; end if;
        insert into private.support_read as r(organization_id,conversation_id,user_id,read_at)
        values (tenant,thread,actor,read_through)
        on conflict (organization_id,conversation_id,user_id) do update set read_at=greatest(r.read_at,excluded.read_at);
        update private.support_notifications n set read_at=clock_timestamp()
        where n.organization_id=tenant and n.user_id=actor and n.resource_id=thread and n.kind='customer_message' and n.read_at is null
            and not exists(select 1 from public.messages m where m.organization_id=tenant and m.conversation_id=thread
                and m.role='user' and m.created_at>read_through);
        return '{}'::jsonb;
    end if;
    if action='delete' then
        if not admin then raise exception 'support_denied' using errcode='42501'; end if;
        perform private.support_cancel_turns(tenant,c.chatbot_id,thread);
        delete from private.widget_sessions s where s.organization_id=tenant and s.id=c.session_id;
        delete from private.support_notifications n where n.organization_id=tenant and n.resource_id=thread
            and n.kind in ('handover','customer_message','assignment');
        delete from public.conversations t where t.organization_id=tenant and t.id=thread;
        return '{}'::jsonb;
    end if;
    if c.assigned_to is not null and c.assigned_to<>actor and not admin and action<>'note' then
        raise exception 'support_denied' using errcode='42501';
    end if;
    case action
    when 'takeover' then
        if c.status in ('resolved','closed') then raise exception 'support_conflict' using errcode='55P03'; end if;
        if c.handling='human' and c.assigned_to=actor then return '{}'::jsonb; end if;
        update public.conversations set handling='human',handling_revision=handling_revision+1,
            handover_at=coalesce(handover_at,clock_timestamp()),assigned_to=actor where organization_id=tenant and id=thread;
        perform private.support_activity_event(tenant,thread,null,'takeover',jsonb_build_object('agent',actor));
    when 'return_ai' then
        if c.handling='ai' then return '{}'::jsonb; end if;
        update public.conversations set handling='ai',handling_revision=handling_revision+1
        where organization_id=tenant and id=thread;
        perform private.support_activity_event(tenant,thread,null,'returned_to_ai');
    when 'status' then
        next_status := payload->>'status';
        if next_status is null or next_status not in ('open','pending','resolved','closed') then
            raise exception 'support_invalid' using errcode='22023';
        end if;
        if next_status=c.status then return '{}'::jsonb; end if;
        update public.conversations set status=next_status,handling_revision=handling_revision+
            ((next_status in ('resolved','closed')) is distinct from (c.status in ('resolved','closed')))::int
        where organization_id=tenant and id=thread;
        perform private.support_activity_event(tenant,thread,null,'status_changed',jsonb_build_object('status',next_status));
    when 'assign' then
        target := (payload->>'agent')::uuid;
        if target is not null and not exists(select 1 from public.organization_members m where m.organization_id=tenant and m.user_id=target) then
            raise exception 'support_denied' using errcode='42501';
        end if;
        if target is not distinct from c.assigned_to then return '{}'::jsonb; end if;
        update public.conversations set assigned_to=target where organization_id=tenant and id=thread;
        perform private.support_activity_event(tenant,thread,null,'assigned',jsonb_build_object('agent',target));
        if target is not null and target<>actor then perform private.support_notify(tenant,'assignment',thread,target,'',true); end if;
    when 'message' then
        if (payload->>'requestId')::uuid is null or length(trim(coalesce(payload->>'message',''))) not between 1 and 4000 then
            raise exception 'support_invalid' using errcode='22023';
        end if;
        if exists(select 1 from public.messages m where m.organization_id=tenant and m.conversation_id=thread
            and m.delivery_id=(payload->>'requestId')::uuid) then return '{}'::jsonb; end if;
        if c.handling<>'human' or c.status not in ('open','pending') or c.assigned_to is distinct from actor then
            raise exception 'support_conflict' using errcode='55P03';
        end if;
        select m.id into reply from public.messages m where m.organization_id=tenant and m.conversation_id=thread and m.role='user'
        order by m.created_at desc,m.id desc limit 1;
        insert into public.messages(organization_id,conversation_id,role,content,delivery_id,reply_to)
        values (tenant,thread,'agent',payload->>'message',(payload->>'requestId')::uuid,reply);
        perform private.support_activity_event(tenant,thread,null,'agent_reply');
    when 'note' then
        if length(trim(coalesce(payload->>'note',''))) not between 1 and 2000 then raise exception 'support_invalid' using errcode='22023'; end if;
        perform private.support_activity_event(tenant,thread,null,'note',jsonb_build_object('note',payload->>'note'));
    when 'tags' then
        update public.conversations set tags=private.support_tags(payload->'tags') where organization_id=tenant and id=thread;
        perform private.support_activity_event(tenant,thread,null,'tags_updated');
    else raise exception 'support_invalid' using errcode='22023';
    end case;
    return '{}'::jsonb;
end;
$$;

create function public.support_inbox(tenant uuid, filters jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare results jsonb;
begin
    if not private.support_member(tenant) then raise exception 'support_denied' using errcode='42501'; end if;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.last_activity_at desc,x.id desc),'[]') into results from (
        select c.id,c.status,c.handling,c.assigned_to,c.chatbot_id,b.name as bot_name,w.id as website_id,w.name as site_name,
            coalesce(c.last_activity_at,latest.created_at,c.created_at) as last_activity_at,
            left(latest.content,180) as preview,l.name as visitor_name,coalesce(u.unread,0) as unread,
            case when c.internal_user_id is null then 'customer' else 'test' end as channel
        from public.conversations c
        join public.chatbots b on b.organization_id=c.organization_id and b.id=c.chatbot_id
        join public.websites w on w.organization_id=b.organization_id and w.id=b.website_id
        left join public.leads l on l.organization_id=c.organization_id and l.conversation_id=c.id and l.source='website_widget'
        left join private.support_read r on r.organization_id=c.organization_id and r.conversation_id=c.id and r.user_id=auth.uid()
        left join lateral (select m.content,m.created_at from public.messages m where m.organization_id=c.organization_id
            and m.conversation_id=c.id order by m.created_at desc,m.id desc limit 1) latest on true
        left join lateral (select count(*) as unread from public.messages m where m.organization_id=c.organization_id
            and m.conversation_id=c.id and m.role='user' and m.created_at>coalesce(r.read_at,'-infinity')) u on c.channel='widget'
        where c.organization_id=tenant and
            ((filters->>'channel'='test' and c.internal_user_id=auth.uid())
                or (coalesce(filters->>'channel','customer')='customer' and c.channel='widget'))
            and (filters->>'website' is null or w.id=(filters->>'website')::uuid)
            and (filters->>'bot' is null or b.id=(filters->>'bot')::uuid)
            and (filters->>'from' is null or c.created_at>=((filters->>'from')::date::timestamp at time zone 'UTC'))
            and (filters->>'to' is null or c.created_at<(((filters->>'to')::date+1)::timestamp at time zone 'UTC'))
            and (filters->>'status' is null or c.status=filters->>'status')
            and (filters->>'handling' is null or c.handling=filters->>'handling')
            and (filters->>'agent' is null or c.assigned_to=(filters->>'agent')::uuid)
            and (filters->>'unread' is null or u.unread>0)
            and (filters->>'search' is null or strpos(lower(concat_ws(' ',c.id,l.name,l.email,b.name,w.name,latest.content)),
                lower(filters->>'search'))>0)
        order by last_activity_at desc,c.id desc limit 26 offset least(1000,greatest(0,coalesce((filters->>'page')::integer,0)))*25
    ) x;
    return results;
end;
$$;

create function private.support_lead_rows(tenant uuid, filters jsonb) returns setof public.leads
language sql stable set search_path='' as $$
    select l.* from public.leads l where l.organization_id=tenant
        and (filters->>'website' is null or l.website_id=(filters->>'website')::uuid)
        and (filters->>'bot' is null or l.chatbot_id=(filters->>'bot')::uuid)
        and (filters->>'from' is null or l.created_at>=((filters->>'from')::date::timestamp at time zone 'UTC'))
        and (filters->>'to' is null or l.created_at<(((filters->>'to')::date+1)::timestamp at time zone 'UTC'))
        and (filters->>'stage' is null or l.stage=filters->>'stage')
        and (filters->>'priority' is null or l.priority=filters->>'priority')
        and (filters->>'agent' is null or l.assigned_to=(filters->>'agent')::uuid)
        and (filters->>'search' is null or strpos(lower(concat_ws(' ',l.name,l.email,l.fields->>'company',l.fields->>'service',
            l.fields->>'phone',l.fields->>'whatsapp')),lower(filters->>'search'))>0);
$$;

create function public.support_leads(tenant uuid, filters jsonb, exporting boolean default false) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare data jsonb;
begin
    if not private.support_member(tenant,exporting) then raise exception 'support_denied' using errcode='42501'; end if;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]') into data from (
        select l.id,l.name,l.email,l.stage,l.priority,l.assigned_to,l.created_at,l.follow_up_at,l.website_id,l.chatbot_id,
            l.conversation_id,l.source,case when exporting then l.fields else '{}'::jsonb end as fields
        from private.support_lead_rows(tenant,filters) l order by l.created_at desc,l.id desc
        limit case when exporting then 10001 else 26 end
        offset case when exporting then 0 else least(1000,greatest(0,coalesce((filters->>'page')::integer,0)))*25 end
    ) x;
    if exporting and jsonb_array_length(data)>10000 then raise exception 'support_export_limit' using errcode='54000'; end if;
    return data;
end;
$$;

create function public.support_lead(tenant uuid, lead uuid, operation text, payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare l public.leads%rowtype; action text := payload->>'action'; target uuid; f jsonb; next_stage text;
    actor uuid := auth.uid(); admin boolean;
begin
    if not private.support_member(tenant) then raise exception 'support_denied' using errcode='42501'; end if;
    if operation='read' then
        select * into l from public.leads t where t.organization_id=tenant and t.id=lead
            and (payload->>'website' is null or t.website_id=(payload->>'website')::uuid)
            and (payload->>'bot' is null or t.chatbot_id=(payload->>'bot')::uuid);
        if not found then raise exception 'support_scope' using errcode='P0002'; end if;
        return to_jsonb(l)||jsonb_build_object('activity',private.support_activity_json(tenant,null,lead));
    end if;
    if operation<>'write' then raise exception 'support_invalid' using errcode='22023'; end if;
    select * into l from public.leads t where t.organization_id=tenant and t.id=lead
        and (payload->>'website' is null or t.website_id=(payload->>'website')::uuid)
        and (payload->>'bot' is null or t.chatbot_id=(payload->>'bot')::uuid) for update;
    if not found then raise exception 'support_scope' using errcode='P0002'; end if;
    admin := private.support_member(tenant,true);
    if l.assigned_to is not null and l.assigned_to<>actor and not admin and action<>'note' then
        raise exception 'support_denied' using errcode='42501';
    end if;
    case action
    when 'stage' then
        next_stage := payload->>'stage';
        if next_stage is null or next_stage not in ('new','contacted','qualified','proposal_sent','negotiation','converted','lost') then
            raise exception 'support_invalid' using errcode='22023';
        end if;
        if next_stage=l.stage then return '{}'::jsonb; end if;
        update public.leads set stage=next_stage,updated_at=clock_timestamp() where organization_id=tenant and id=lead;
        perform private.support_activity_event(tenant,null,lead,'stage_changed',jsonb_build_object('previous',l.stage,'stage',next_stage));
    when 'assign' then
        target := (payload->>'agent')::uuid;
        if target is not null and not exists(select 1 from public.organization_members m where m.organization_id=tenant and m.user_id=target) then
            raise exception 'support_denied' using errcode='42501';
        end if;
        if target is not distinct from l.assigned_to then return '{}'::jsonb; end if;
        update public.leads set assigned_to=target,updated_at=clock_timestamp() where organization_id=tenant and id=lead;
        perform private.support_activity_event(tenant,null,lead,'assigned',jsonb_build_object('agent',target));
    when 'edit' then
        f := payload->'fields';
        if not private.support_valid_fields(f) or coalesce(payload->>'priority','') not in ('low','medium','high','urgent') then
            raise exception 'support_invalid' using errcode='22023';
        end if;
        update public.leads set fields=f,name=f->>'fullName',email=f->>'email',priority=payload->>'priority',
            tags=private.support_tags(payload->'tags'),follow_up_at=(payload->>'followUp')::timestamptz,updated_at=clock_timestamp()
        where organization_id=tenant and id=lead;
        perform private.support_activity_event(tenant,null,lead,'updated');
    when 'note' then
        if length(trim(coalesce(payload->>'note',''))) not between 1 and 2000 then raise exception 'support_invalid' using errcode='22023'; end if;
        perform private.support_activity_event(tenant,null,lead,'note',jsonb_build_object('note',payload->>'note'));
    when 'delete' then
        if not admin then raise exception 'support_denied' using errcode='42501'; end if;
        delete from private.support_notifications n where n.organization_id=tenant and n.resource_id=lead
            and n.kind in ('new_lead','follow_up');
        delete from public.leads where organization_id=tenant and id=lead;
    else raise exception 'support_invalid' using errcode='22023';
    end case;
    return '{}'::jsonb;
end;
$$;

create function public.support_configuration(tenant uuid, bot uuid default null, form jsonb default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare f jsonb; field_config jsonb; keys text[] := '{}'; k text;
begin
    if not private.support_member(tenant,form is not null) then raise exception 'support_denied' using errcode='42501'; end if;
    if bot is null and form is null then
        return jsonb_build_object(
            'canManage',private.support_member(tenant,true),
            'userId',auth.uid(),
            'agents',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.display_name,'role',m.role)
               order by p.display_name nulls last,p.id),'[]') from public.organization_members m
               join public.profiles p on p.id=m.user_id where m.organization_id=tenant),
            'bots',(select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'site',b.website_id)
               order by b.name,b.id),'[]') from public.chatbots b where b.organization_id=tenant));
    end if;
    select b.support_lead_form into f from public.chatbots b where b.organization_id=tenant and b.id=bot;
    if not found then raise exception 'support_scope' using errcode='P0002'; end if;
    if form is null then return f; end if;
    if jsonb_typeof(form) is distinct from 'object' or length(form::text)>4500
        or jsonb_typeof(form->'enabled') is distinct from 'boolean' or jsonb_typeof(form->'gradual') is distinct from 'boolean'
        or length(trim(coalesce(form->>'disclosure',''))) not between 1 and 500 or jsonb_typeof(form->'fields') is distinct from 'array'
        or jsonb_array_length(form->'fields')>12 or (form->'enabled'='true' and jsonb_array_length(form->'fields')=0)
        or (form-'enabled'-'gradual'-'disclosure'-'fields')<>'{}' then raise exception 'support_invalid' using errcode='22023'; end if;
    for field_config in select value from jsonb_array_elements(form->'fields') loop
        k := field_config->>'key';
        if k is null or k=any(keys) or not private.support_valid_fields(jsonb_build_object(k,
            case k when 'email' then 'test@example.invalid' when 'website' then 'https://example.invalid'
                when 'phone' then '1234567' when 'whatsapp' then '1234567' when 'contactMethod' then 'email' else 'x' end))
            or length(trim(coalesce(field_config->>'label',''))) not between 1 and 80
            or jsonb_typeof(field_config->'required') is distinct from 'boolean'
            or (field_config-'key'-'label'-'required')<>'{}' then raise exception 'support_invalid' using errcode='22023'; end if;
        keys := array_append(keys,k);
    end loop;
    update public.chatbots set support_lead_form=form,support_form_revision=gen_random_uuid()
        where organization_id=tenant and id=bot and support_lead_form is distinct from form;
    return form;
end;
$$;

create function public.support_notifications(tenant uuid, payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); action text := payload->>'action'; kind text := payload->>'kind'; admin boolean;
begin
    if not private.support_member(tenant) then raise exception 'support_denied' using errcode='42501'; end if;
    admin := private.support_member(tenant,true);
    if action='read' or action='read_all' then
        update private.support_notifications n set read_at=clock_timestamp() where n.organization_id=tenant
            and n.user_id=actor and n.read_at is null and (admin or n.kind not in ('usage_limit','knowledge_failure')) and (action='read_all' or n.id=(payload->>'id')::uuid);
    elsif action='preference' then
        if kind is null or kind not in ('new_lead','handover','customer_message','assignment','follow_up','knowledge_failure','usage_limit')
            or jsonb_typeof(payload->'enabled') is distinct from 'boolean' then raise exception 'support_invalid' using errcode='22023'; end if;
        if not admin and kind in ('usage_limit','knowledge_failure') then
            raise exception 'support_denied' using errcode='42501';
        end if;
        insert into private.support_preferences(organization_id,user_id,kind,enabled)
        values (tenant,actor,kind,(payload->>'enabled')::boolean)
        on conflict (organization_id,user_id,kind) do update set enabled=excluded.enabled;
    elsif action is not null then raise exception 'support_invalid' using errcode='22023';
    end if;
    insert into private.support_notifications(organization_id,user_id,kind,resource_id,episode)
    select tenant,actor,'follow_up',l.id,extract(epoch from l.follow_up_at)::text from public.leads l
    where l.organization_id=tenant and l.assigned_to=actor and l.follow_up_at<=now() and l.stage not in ('converted','lost')
        and not exists(select 1 from private.support_preferences p where p.organization_id=tenant and p.user_id=actor and p.kind='follow_up' and not p.enabled)
        and not exists(select 1 from private.support_notifications n where n.organization_id=tenant and n.user_id=actor
            and n.kind='follow_up' and n.resource_id=l.id and n.episode=extract(epoch from l.follow_up_at)::text)
    order by l.follow_up_at,l.id limit 100 on conflict do nothing;
    return jsonb_build_object(
        'canManage',admin,
        'unread',(select count(*) from private.support_notifications n where n.organization_id=tenant and n.user_id=actor
            and n.read_at is null and (admin or n.kind not in ('usage_limit','knowledge_failure'))),
        'items',(select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]') from (
            select n.id,n.kind,n.resource_id,n.created_at,n.read_at,coalesce(l.website_id,k.website_id,b.website_id) as website_id
            from private.support_notifications n
            left join public.leads l on l.organization_id=n.organization_id and l.id=n.resource_id and n.kind in ('new_lead','follow_up')
            left join public.knowledge_sources k on k.organization_id=n.organization_id and k.id=n.resource_id and n.kind='knowledge_failure'
            left join public.conversations c on c.organization_id=n.organization_id and c.id=n.resource_id
                and n.kind in ('assignment','customer_message','handover')
            left join public.chatbots b on b.organization_id=n.organization_id
                and b.id=case when n.kind='usage_limit' then n.resource_id else c.chatbot_id end
            where n.organization_id=tenant and n.user_id=actor and (admin or n.kind not in ('usage_limit','knowledge_failure'))
            order by n.created_at desc,n.id desc limit 40) x),
        'preferences',(select coalesce(jsonb_object_agg(p.kind,p.enabled),'{}') from private.support_preferences p
           where p.organization_id=tenant and p.user_id=actor and (admin or p.kind not in ('usage_limit','knowledge_failure'))));
end;
$$;

create function private.support_knowledge_failure() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    if new.state='failed' and old.state is distinct from new.state then
        perform private.support_notify(new.organization_id,'knowledge_failure',new.source_id,null,
            (clock_timestamp() at time zone 'UTC')::date::text);
    end if;
    return new;
end;
$$;
create trigger support_knowledge_failure after update of state on private.knowledge_jobs
    for each row execute function private.support_knowledge_failure();

-- Administrators can purge old closed transcripts or leads in batches. Retained leads detach
-- when a transcript is removed. Their consent record and contact information follow lead retention.
create function public.support_retention(tenant uuid, resource text, before_day date) returns integer
language plpgsql security definer set search_path='' as $$
declare row_id uuid; removed integer := 0;
begin
    if not private.support_member(tenant,true) then raise exception 'support_denied' using errcode='42501'; end if;
    if before_day is null or before_day>(clock_timestamp() at time zone 'UTC')::date then
        raise exception 'support_invalid' using errcode='22023';
    end if;
    if resource='conversations' then
        for row_id in select c.id from public.conversations c where c.organization_id=tenant and c.channel='widget'
            and c.status in ('resolved','closed') and c.last_activity_at<(before_day::timestamp at time zone 'UTC')
            order by c.id limit 100 loop
            perform pg_advisory_xact_lock(hashtextextended(row_id::text,0));
            if exists(select 1 from public.conversations c where c.organization_id=tenant and c.id=row_id
                and c.status in ('resolved','closed') and c.last_activity_at<(before_day::timestamp at time zone 'UTC')) then
                perform public.support_conversation(tenant,row_id,'write','{"action":"delete"}');
                removed := removed+1;
            end if;
        end loop;
    elsif resource='leads' then
        for row_id in select l.id from public.leads l where l.organization_id=tenant and l.created_at<(before_day::timestamp at time zone 'UTC')
            order by l.id limit 100 for update skip locked loop
            perform public.support_lead(tenant,row_id,'write','{"action":"delete"}');
            removed := removed+1;
        end loop;
    else raise exception 'support_invalid' using errcode='22023';
    end if;
    return removed;
end;
$$;

revoke all on function private.support_notify(uuid,text,uuid,uuid,text,boolean),
    private.support_activity_event(uuid,uuid,uuid,text,jsonb),private.support_message_activity(),private.support_mirror_widget(),
    private.support_thread(uuid,uuid,uuid),private.support_cancel_turns(uuid,uuid,uuid),private.support_tags(jsonb),private.support_activity_json(uuid,uuid,uuid),
    private.support_lead_rows(uuid,jsonb),private.support_valid_fields(jsonb),private.support_knowledge_failure()
    from public,anon,authenticated,service_role;

revoke all on function public.support_conversation(uuid,uuid,text,jsonb),public.support_inbox(uuid,jsonb),
    public.support_leads(uuid,jsonb,boolean),public.support_lead(uuid,uuid,text,jsonb),
    public.support_configuration(uuid,uuid,jsonb),public.support_notifications(uuid,jsonb),public.support_retention(uuid,text,date)
    from public,anon,service_role;
grant execute on function public.support_conversation(uuid,uuid,text,jsonb),public.support_inbox(uuid,jsonb),
    public.support_leads(uuid,jsonb,boolean),public.support_lead(uuid,uuid,text,jsonb),
    public.support_configuration(uuid,uuid,jsonb),public.support_notifications(uuid,jsonb),public.support_retention(uuid,text,date)
    to authenticated;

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
    if exists(select 1 from public.conversations c where c.organization_id=tenant and c.id=sid and c.channel='widget'
        and (c.handling<>'ai' or c.status not in ('open','pending'))) then
        raise exception 'support_conflict' using errcode='55P03';
    end if;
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
        estimated_usd=case when verified is not null then private.ai_usage_cost(usage) end where t.id=turn and t.organization_id=tenant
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

