-- Public-widget shapes and private settings are stored separately. Neither is granted to browser roles.
alter table public.chatbots
    add column builder_revision integer not null default 0 check(builder_revision >= 0),
    add column draft_widget jsonb,
    add column draft_ai jsonb,
    add column published_widget jsonb,
    add column published_ai jsonb,
    add column published_at timestamptz,
    add check ((draft_widget is null) = (draft_ai is null)),
    add check ((published_widget is null) = (published_ai is null));

create function private.builder_png(value jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare raw text; bytes bytea; w bigint; h bigint;
begin
    if value='null'::jsonb then return true; end if;
    raw := value #>> '{}';
    if jsonb_typeof(value) is distinct from 'string' or length(raw)>32790
       or raw !~ '^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$' then return false; end if;
    begin bytes := decode(substr(raw,23),'base64');
    exception when invalid_parameter_value then return false; end;
    if length(bytes) not between 45 and 24576
       or substr(bytes,1,16)<>decode('89504e470d0a1a0a0000000d49484452','hex')
       or substr(bytes,length(bytes)-11)<>decode('0000000049454e44ae426082','hex')
       or replace(encode(bytes,'base64'),chr(10),'')<>substr(raw,23) then return false; end if;
    w := get_byte(bytes,16)::bigint*16777216 + get_byte(bytes,17)*65536 + get_byte(bytes,18)*256 + get_byte(bytes,19);
    h := get_byte(bytes,20)::bigint*16777216 + get_byte(bytes,21)*65536 + get_byte(bytes,22)*256 + get_byte(bytes,23);
    return w between 1 and 512 and h between 1 and 512;
end;
$$;

create function private.builder_assert(tenant uuid,site uuid,bot uuid,w jsonb,a jsonb,publishing boolean) returns void
language plpgsql set search_path='' as $$
declare
    k text; entry jsonb; selected uuid;
    w_keys text[] := array['name','description','avatar','logo','primary','header','background','assistantBubble','visitorBubble',
        'welcome','suggestions','placeholder','icon','position','width','height','radius','theme','language','supportMessage',
        'whatsapp','email','leads','privacyUrl','showBranding','domains'];
    a_keys text[] := array['personality','instructions','dailyTokens','requestsPerMinute','knowledgeSourceIds'];
begin
    if jsonb_typeof(w) is distinct from 'object' or jsonb_typeof(a) is distinct from 'object' or
       not (w ?& w_keys) or not (a ?& a_keys) or w-w_keys<>'{}'::jsonb or a-a_keys<>'{}'::jsonb then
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

create function private.builder_engine_settings(w jsonb,a jsonb) returns jsonb
language sql immutable set search_path='' as $$
    select jsonb_build_object('instructions',a->>'instructions','contact',left(concat_ws(' · ',
        nullif(w->>'email',''),case when w->>'whatsapp'<>'' then 'WhatsApp ' || (w->>'whatsapp') end),240),
        'dailyTokens',a->'dailyTokens','requestsPerMinute',a->'requestsPerMinute',
        'personality',a->>'personality','language',w->>'language','supportMessage',w->>'supportMessage')
$$;

create function private.builder_summary(b public.chatbots) returns jsonb
language sql stable set search_path='' as $$
    select jsonb_build_object('id',(b).id,'name',(b).name,'status',(b).status,'revision',(b).builder_revision,
        'publishedAt',(b).published_at,'hasUnpublishedChanges',
        (b).draft_widget is distinct from (b).published_widget or (b).draft_ai is distinct from (b).published_ai)
$$;

create function public.chatbot_builder(tenant uuid,site uuid,operation text,bot uuid,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; w jsonb; a jsonb; expected integer; target uuid;
begin
    perform private.assert_chat_test_scope(tenant,site,auth.uid());
    if operation='list' then
        return coalesce((select jsonb_agg(private.builder_summary(c.item) order by c.created_at desc)
            from (select cb as item, cb.created_at from public.chatbots cb where cb.organization_id=tenant and cb.website_id=site order by cb.created_at desc limit 50) c),'[]'::jsonb);
    end if;
    if operation='detail' then
        select cb.* into b from public.chatbots cb where cb.organization_id=tenant and cb.website_id=site and cb.id=bot;
        if not found then raise exception 'builder_not_found' using errcode='P0002'; end if;
        return private.builder_summary(b)||jsonb_build_object('draft',
            case when b.draft_widget is not null then jsonb_build_object('widget',b.draft_widget,'ai',b.draft_ai) end,
            'legacy',case when b.draft_widget is null then jsonb_build_object('instructions',b.configuration->'internalChat'->'instructions',
                'contact',b.configuration->'internalChat'->'contact','dailyTokens',b.configuration->'internalChat'->'dailyTokens',
                'requestsPerMinute',b.configuration->'internalChat'->'requestsPerMinute') end,
            'sources',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'title',s.title,'status',s.status) order by s.created_at)
                from public.knowledge_sources s where s.organization_id=tenant and s.website_id=site and s.chatbot_id=bot and s.source_type is not null),'[]'::jsonb));
    end if;

    if operation is null or operation not in ('save','publish','disable','duplicate','delete') or payload->>'revision' is null
       or payload->>'revision' !~ '^[0-9]{1,9}$' then raise exception 'builder_invalid' using errcode='22023'; end if;
    expected := (payload->>'revision')::integer;
    -- Changes to settings share the existing quota serialization boundary.
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    if bot is not null then
        select cb.* into b from public.chatbots cb where cb.organization_id=tenant and cb.website_id=site and cb.id=bot for update;
        if not found then raise exception 'builder_not_found' using errcode='P0002'; end if;
        if b.builder_revision<>expected then raise exception 'builder_stale' using errcode='40001'; end if;
    elsif operation<>'save' or expected<>0 then raise exception 'builder_invalid' using errcode='22023'; end if;

    if operation='delete' then
        delete from public.chatbots cb where cb.id=bot and cb.organization_id=tenant and cb.website_id=site;
        return '{}'::jsonb;
    elsif operation='disable' then
        update public.chatbots cb set status='paused',builder_revision=builder_revision+1 where cb.id=bot returning cb.* into b;
    elsif operation='publish' then
        perform private.builder_assert(tenant,site,bot,b.draft_widget,b.draft_ai,true);
        update public.chatbots cb set published_widget=b.draft_widget,published_ai=b.draft_ai,published_at=clock_timestamp(),
            status='active',builder_revision=builder_revision+1 where cb.id=bot returning cb.* into b;
    else
        if operation='duplicate' then
            w := jsonb_set(b.draft_widget,'{name}',to_jsonb(left(b.draft_widget->>'name',113)||' (copy)'));
            a := jsonb_set(b.draft_ai,'{knowledgeSourceIds}','[]'::jsonb);
            target := null;
        else
            w := payload->'draft'->'widget'; a := payload->'draft'->'ai'; target := bot;
        end if;
        perform private.builder_assert(tenant,site,target,w,a,false);
        if target is null then
            if (select count(*) from public.chatbots cb where cb.organization_id=tenant and cb.website_id=site)>=50 then
                raise exception 'builder_limit' using errcode='54000';
            end if;
            insert into public.chatbots(organization_id,website_id,name,configuration,draft_widget,draft_ai,builder_revision)
            values(tenant,site,trim(w->>'name'),jsonb_build_object('internalChat',private.builder_engine_settings(w,a)),w,a,1)
            returning * into b;
        else
            update public.chatbots cb set name=trim(w->>'name'),draft_widget=w,draft_ai=a,builder_revision=builder_revision+1,
                configuration=jsonb_set(case when jsonb_typeof(cb.configuration)='object' then cb.configuration else '{}'::jsonb end,
                    '{internalChat}',private.builder_engine_settings(w,a),true)
            where cb.id=target returning cb.* into b;
        end if;
    end if;
    return private.builder_summary(b);
end;
$$;

create function private.guard_builder_chat_settings() returns trigger
language plpgsql set search_path='' as $$
begin
    if old.draft_widget is not null and new.builder_revision=old.builder_revision
       and (new.configuration->'internalChat' is distinct from old.configuration->'internalChat'
            or new.name is distinct from old.name) then
        raise exception 'use_builder_to_edit_chat_settings' using errcode='22023';
    end if;
    return new;
end;
$$;
create trigger guard_builder_chat_settings before update on public.chatbots
for each row execute function private.guard_builder_chat_settings();

create function private.builder_selects_source(bot uuid,source uuid) returns boolean
language sql stable set search_path='' as $$
    select exists(select 1 from public.chatbots b where b.id=bot and
        (b.draft_ai is null or (b.draft_ai->'knowledgeSourceIds') ? source::text))
$$;

revoke all on function private.builder_png(jsonb),private.builder_assert(uuid,uuid,uuid,jsonb,jsonb,boolean),
    private.builder_engine_settings(jsonb,jsonb),private.builder_summary(public.chatbots),private.guard_builder_chat_settings(),
    private.builder_selects_source(uuid,uuid) from public,anon,authenticated;
revoke all on function public.chatbot_builder(uuid,uuid,text,uuid,jsonb) from public,anon;
grant execute on function public.chatbot_builder(uuid,uuid,text,uuid,jsonb) to authenticated;

-- Private testing uses the saved draft selection. Legacy bots retain Phase 4 behavior.
create or replace function public.knowledge_search(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid,
    query_vector text, embedding_model text, threshold double precision) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v extensions.vector(1536);
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if not private.knowledge_thread(tenant,site,actor,bot,thread) then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    if query_vector is null then
        return to_jsonb(exists(select 1 from public.knowledge_sources s join public.documents d
            on d.organization_id=s.organization_id and d.knowledge_source_id=s.id where s.organization_id=tenant
            and s.website_id=site and s.chatbot_id=bot and private.builder_selects_source(bot,s.id) and s.status='ready' and d.embedding_model=knowledge_search.embedding_model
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
            where s.organization_id=tenant and s.website_id=site and s.chatbot_id=bot and private.builder_selects_source(bot,s.id)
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

