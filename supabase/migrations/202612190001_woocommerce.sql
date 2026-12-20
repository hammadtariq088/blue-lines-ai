-- Phase 9. Store credentials, jobs and catalog are exposed only by scoped RPCs.
alter table public.chatbots add unique (organization_id,website_id,id);

create table private.woo_connections (
    id uuid primary key,
    organization_id uuid not null,
    website_id uuid not null,
    chatbot_id uuid,
    origin text not null check (origin ~ '^https://[a-z0-9.-]+$' and length(origin)<=300),
    name text not null check (length(name) between 2 and 120),
    credentials text not null check (credentials like 'v1.%' and length(credentials)<=2048),
    webhook_secret text check (webhook_secret like 'v1.%' and length(webhook_secret)<=512),
    currency text not null check (currency ~ '^[A-Z]{3}$'),
    interval_minutes integer not null default 0 check (interval_minutes in (0,60,360,1440)),
    exclusions bigint[] not null default '{}' check (cardinality(exclusions)<=100),
    in_stock_only boolean not null default true,
    cards boolean not null default true,
    cart boolean not null default false,
    order_tracking boolean not null default false,
    checked_at timestamptz not null default clock_timestamp(),
    synced_at timestamptz,
    full_sync_started_at timestamptz,
    scan_started_at timestamptz,
    last_webhook_at timestamptz,
    unique(organization_id,website_id),
    unique(organization_id,website_id,id),
    foreign key(organization_id,website_id) references public.websites(organization_id,id) on delete cascade,
    foreign key(organization_id,website_id,chatbot_id) references public.chatbots(organization_id,website_id,id)
        on delete set null (chatbot_id)
);

create table private.woo_products (
    organization_id uuid not null, website_id uuid not null, connection_id uuid not null,
    product_id bigint not null check (product_id>0),
    product jsonb not null check (jsonb_typeof(product)='object'),
    price numeric(24,8) check (price>=0),
    max_price numeric(24,8) check (max_price>=price),
    stock text not null check (stock in ('instock','outofstock','onbackorder')),
    search_document tsvector not null,
    embedding extensions.vector(1536),
    synced_at timestamptz not null,
    generation uuid not null,
    primary key(organization_id,website_id,connection_id,product_id),
    foreign key(organization_id,website_id,connection_id)
        references private.woo_connections(organization_id,website_id,id) on delete cascade
);
create index woo_products_search_idx on private.woo_products using gin(search_document);
create index woo_products_sku_idx on private.woo_products(organization_id,website_id,connection_id,lower(product->>'sku'));

create table private.woo_jobs (
    organization_id uuid not null, website_id uuid not null, connection_id uuid not null,
    generation uuid not null default gen_random_uuid(),
    state text not null default 'idle' check(state in ('idle','queued','running','completed','cancelled','failed')),
    due_at timestamptz,
    lease uuid,
    lease_until timestamptz,
    attempts integer not null default 0 check (attempts>=0),
    page integer not null default 1 check (page between 1 and 1001),
    pages integer,
    started_at timestamptz,
    modified_after timestamptz,
    full_scan boolean not null default true,
    refresh_pending boolean not null default false,
    error text check (length(error)<=200),
    primary key (organization_id,website_id,connection_id),
    foreign key(organization_id,website_id,connection_id)
        references private.woo_connections(organization_id,website_id,id) on delete cascade
);
create index woo_jobs_due_idx on private.woo_jobs(due_at) where due_at is not null;

create table private.woo_deliveries (
    organization_id uuid not null, website_id uuid not null, connection_id uuid not null,
    digest text not null check(digest ~ '^[0-9a-f]{64}$'),
    delivery text not null check(length(delivery) between 1 and 100),
    received_at timestamptz not null default clock_timestamp(),
    primary key(organization_id,website_id,connection_id,digest),
    unique(organization_id,website_id,connection_id,delivery),
    foreign key(organization_id,website_id,connection_id)
        references private.woo_connections(organization_id,website_id,id) on delete cascade
);
create index woo_deliveries_expiry_idx on private.woo_deliveries(received_at);
alter table private.woo_connections enable row level security;
alter table private.woo_products enable row level security;
alter table private.woo_jobs enable row level security;
alter table private.woo_deliveries enable row level security;
revoke all on private.woo_connections, private.woo_products, private.woo_jobs, private.woo_deliveries
    from public, anon, authenticated, service_role;

create function private.woo_search(tenant uuid,site uuid,store uuid,filters jsonb,public_search boolean)
returns table(product jsonb, synced_at timestamptz, rank real)
language sql stable set search_path='' as $$
    with terms as (select plainto_tsquery('pg_catalog.simple',left(coalesce(filters->>'q',''),160)) as q,
        case when public_search then (filters->>'vector')::extensions.vector(1536) end as vector)
    select p.product,p.synced_at,
      (case when lower(p.product->>'sku')=lower(filters->>'q') and filters->>'q'<>'' or exists(select 1 from jsonb_array_elements(p.product->'variations') v
          where lower(v->>'sku')=lower(filters->>'q') and v->>'sku'<>'') then 10 else 0 end
       + ts_rank(p.search_document,terms.q) + coalesce(1-(p.embedding operator(extensions.<=>) terms.vector),0))::real
    from private.woo_products p
    join private.woo_connections c on (c.organization_id,c.website_id,c.id)=(p.organization_id,p.website_id,p.connection_id)
    cross join terms
    where (p.organization_id,p.website_id,p.connection_id)=(tenant,site,store)
      and (not public_search or (not p.product_id=any(c.exclusions) and p.synced_at>now()-interval '8 days'
          and (not c.in_stock_only or p.stock in ('instock','onbackorder'))))
      and (coalesce(filters->>'q','')='' or p.search_document @@ terms.q
           or lower(p.product->>'sku')=lower(filters->>'q')
           or exists(select 1 from jsonb_array_elements(p.product->'variations') v where lower(v->>'sku')=lower(filters->>'q'))
           or (p.embedding operator(extensions.<=>) terms.vector)<0.55)
      and (filters->>'currency' is null or p.product->>'currency'=filters->>'currency')
      and (filters->>'stock' is null or p.stock=filters->>'stock')
      and (filters->>'category' is null or exists(select 1 from jsonb_array_elements_text(p.product->'categories') as category(value)
          where lower(category.value)=lower(filters->>'category')))
      and (filters->>'attribute' is null or exists(select 1 from jsonb_array_elements_text(p.product->'attributes') as attribute(value)
          where lower(attribute.value)=lower(filters->>'attribute')))
      and (filters->>'maxPrice' is null or p.price <= (filters->>'maxPrice')::numeric)
      and (filters->>'minPrice' is null or p.max_price >= (filters->>'minPrice')::numeric)
      and (not (filters ? 'skuList') or exists(select 1 from jsonb_array_elements_text(filters->'skuList') as item(value)
          where lower(p.product->>'sku')=lower(item.value) or exists(
              select 1 from jsonb_array_elements(p.product->'variations') v where lower(v->>'sku')=lower(item.value))))
      and (not (filters ? 'relatedSku') or p.product_id in (
          select value::bigint from private.woo_products related
          cross join lateral jsonb_array_elements_text(related.product->'relatedIds')
          where (related.organization_id,related.website_id,related.connection_id)=(tenant,site,store)
            and not related.product_id=any(c.exclusions) and related.synced_at>now()-interval '8 days'
            and lower(related.product->>'sku')=lower(filters->>'relatedSku')))
      and (not (filters ? 'ids') or p.product_id in (select value::bigint from jsonb_array_elements_text(filters->'ids')))
    order by 3 desc,p.product_id
    limit case when public_search then 6 else 26 end
    offset case when public_search then 0 else (greatest(1,least(500,coalesce((filters->>'page')::integer,1)))-1)*25 end;
$$;

create function public.woo_admin(tenant uuid,site uuid,operation text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.woo_connections; j private.woo_jobs; registered text; result jsonb;
begin
    if not private.has_org_role(tenant,array['organization_owner','organization_admin']::public.organization_role[]) then
        raise exception 'woo_forbidden' using errcode='42501';
    end if;
    select url into registered from public.websites where organization_id=tenant and id=site for share;
    if not found then raise exception 'woo_site' using errcode='P0002'; end if;
    -- Serialize management and webhook changes with the worker's connection lock.
    select * into c from private.woo_connections where (organization_id,website_id)=(tenant,site) for update;

    if operation='connect' then
        if split_part(registered,'/',1)<>'https:' or lower(split_part(registered,'/',3))<>payload->>'originHost' or
            payload->>'origin'<>'https://' || (payload->>'originHost') then raise exception 'woo_origin' using errcode='22023'; end if;
        if c.id is null then
            insert into private.woo_connections(id,organization_id,website_id,origin,name,credentials,currency)
            values((payload->>'id')::uuid,tenant,site,payload->>'origin',payload->>'name',payload->>'credentials',payload->>'currency')
            returning * into c;
            insert into private.woo_jobs(organization_id,website_id,connection_id) values(tenant,site,c.id);
        elsif c.id=(payload->>'id')::uuid and c.origin=payload->>'origin' then
            update private.woo_connections set name=payload->>'name',credentials=payload->>'credentials',currency=payload->>'currency',
                checked_at=clock_timestamp(),full_sync_started_at=null where id=c.id;
            update private.woo_jobs set state='idle', lease=null,lease_until=null,due_at=null,started_at=null,attempts=0,
                page=1,pages=null,refresh_pending=false,error=null where (organization_id,website_id,connection_id)=(tenant,site,c.id);
            if c.currency<>payload->>'currency' then
                delete from private.woo_products where (organization_id,website_id,connection_id)=(tenant,site,c.id);
            end if;
        else raise exception 'woo_connection_conflict' using errcode='23505';
        end if;
        return jsonb_build_object('id',c.id);
    elsif operation='status' then
        if c.id is null then return null; end if;
        select * into j from private.woo_jobs where (organization_id,website_id,connection_id)=(tenant,site,c.id);
        select jsonb_build_object('products',count(*),'outOfStock',count(*) filter(where stock='outofstock'),
            'categories',(select count(distinct value) from private.woo_products p2 cross join lateral
                jsonb_array_elements_text(p2.product->'categories') where (p2.organization_id,p2.website_id,p2.connection_id)=(tenant,site,c.id)),
            'variations',coalesce(sum(jsonb_array_length(product->'variations')),0))
        into result from private.woo_products where (organization_id,website_id,connection_id)=(tenant,site,c.id);
        return jsonb_build_object('id',c.id,'name',c.name,'origin',c.origin,'currency',c.currency,'checkedAt',c.checked_at,
            'syncedAt',c.synced_at,'lastWebhookAt',c.last_webhook_at,'webhookConfigured',c.webhook_secret is not null,
            'settings',jsonb_build_object('intervalMinutes',c.interval_minutes,'chatbotId',c.chatbot_id,'excludedIds',c.exclusions,
                'inStockOnly',c.in_stock_only,'cards',c.cards,'cart',c.cart,'orderTracking',c.order_tracking),
            'job',jsonb_build_object('state',j.state,'page',j.page,'pages',j.pages,'error',j.error,'dueAt',j.due_at),'counts',result);
    end if;
    if c.id is null or c.id is distinct from (payload->>'id')::uuid then raise exception 'woo_store' using errcode='P0002'; end if;
    if operation='disconnect' then
        delete from private.woo_connections where (organization_id,website_id,id)=(tenant,site,c.id);
    elsif operation='settings' then
        update private.woo_connections set interval_minutes=(payload->>'intervalMinutes')::integer,
            chatbot_id=(payload->>'chatbotId')::uuid, exclusions=array(select value::bigint from jsonb_array_elements_text(payload->'excludedIds')),
            in_stock_only=(payload->>'inStockOnly')::boolean,cards=(payload->>'cards')::boolean,
            cart=(payload->>'cart')::boolean,order_tracking=(payload->>'orderTracking')::boolean
        where (organization_id,website_id,id)=(tenant,site,c.id);
        update private.woo_jobs set due_at=case when (payload->>'intervalMinutes')::integer>0
            then clock_timestamp()+make_interval(mins=>(payload->>'intervalMinutes')::integer) end
        where (organization_id,website_id,connection_id)=(tenant,site,c.id) and state not in ('queued','running');
    elsif operation='webhook' then
        update private.woo_connections set webhook_secret=payload->>'secret' where (organization_id,website_id,id)=(tenant,site,c.id);
    elsif operation='queue' then
        update private.woo_jobs set state='queued',due_at=clock_timestamp(),generation=gen_random_uuid(),page=1,pages=null,
            attempts=0,error=null,lease=null,lease_until=null,started_at=null,full_scan=(payload->>'full')::boolean,refresh_pending=false
        where (organization_id,website_id,connection_id)=(tenant,site,c.id) and state not in ('queued','running');
    elsif operation='cancel' then
        update private.woo_jobs set state='cancelled',due_at=null,lease=null,lease_until=null,refresh_pending=false
        where (organization_id,website_id,connection_id)=(tenant,site,c.id) and state in ('queued','running');
    elsif operation='catalog' then
        return coalesce((select jsonb_agg(to_jsonb(p)) from private.woo_search(tenant,site,c.id,payload,false) p),'[]'::jsonb);
    else raise exception 'woo_operation' using errcode='22023';
    end if;
    return null;
end;
$$;

create function public.woo_claim(run uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.woo_connections; j private.woo_jobs; full_scan_needed boolean;
begin
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-woo-jobs',0));
    update private.woo_jobs set state='failed',error='Synchronization retries exhausted.',due_at=null,lease=null,lease_until=null
      where state in ('running','queued') and due_at<=clock_timestamp() and attempts>=4;
    if (select count(*) from private.woo_jobs where state='running' and lease_until>clock_timestamp())>=2 then return null; end if;
    select * into j from private.woo_jobs where due_at<=clock_timestamp()
      order by due_at,connection_id limit 1 for update skip locked;
    if not found then return null; end if;
    select * into c from private.woo_connections where (organization_id,website_id,id)=(j.organization_id,j.website_id,j.connection_id);
    full_scan_needed := c.full_sync_started_at is null or c.full_sync_started_at<clock_timestamp()-interval '7 days'
        or (j.state in ('running','queued') and j.full_scan);
    update private.woo_jobs set state='running',lease=run,lease_until=clock_timestamp()+interval '75 seconds',
        due_at=clock_timestamp()+interval '75 seconds', attempts=case when started_at is null then 1 else attempts+1 end,
        started_at=coalesce(started_at,clock_timestamp()), full_scan=case when started_at is null then full_scan_needed else full_scan end,
        modified_after=case when started_at is not null then modified_after when not full_scan_needed
            then c.scan_started_at-interval '5 minutes' end,
        generation=case when started_at is null then gen_random_uuid() else generation end
        where (organization_id,website_id,connection_id)=(j.organization_id,j.website_id,j.connection_id) returning * into j;
    return jsonb_build_object('id',c.id,'tenant',c.organization_id,'site',c.website_id,'origin',c.origin,'credentials',c.credentials,
        'currency',c.currency,'page',j.page,'modifiedAfter',j.modified_after);
end;
$$;

create function public.woo_checkpoint(tenant uuid,site uuid,store uuid,run uuid,operation text,payload jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare c private.woo_connections; j private.woo_jobs; p jsonb; total integer;
begin
    select * into c from private.woo_connections where (organization_id,website_id,id)=(tenant,site,store) for update;
    if not found then return false; end if;
    select * into j from private.woo_jobs where (organization_id,website_id,connection_id)=(tenant,site,store)
        and state='running' and lease=run and lease_until>clock_timestamp() for update;
    if not found then return false; end if;
    if operation='failure' then
        update private.woo_jobs set state=case when (payload->>'retry')::boolean and attempts<4 then 'queued' else 'failed' end,
            due_at=case when (payload->>'retry')::boolean and attempts<4
                then clock_timestamp()+make_interval(secs=>greatest(15*attempts,least(900,(payload->>'wait')::integer))) end,
            error=left(payload->>'error',200),lease=null,lease_until=null
        where (organization_id,website_id,connection_id)=(tenant,site,store);
        return true;
    end if;
    total := (payload->>'pages')::integer;
    if operation<>'page' or j.page is distinct from (payload->>'page')::integer or total not between 0 and 1000
        or jsonb_array_length(payload->'rows')>20 then raise exception 'woo_checkpoint' using errcode='22023'; end if;
    -- Full reconciliation requires a stable pagination boundary. Keep the previous catalog on ambiguous absence.
    if j.full_scan and j.pages is not null and j.pages<>total then raise exception 'woo_catalog_changed' using errcode='40001'; end if;
    for p in select value from jsonb_array_elements(payload->'rows') loop
        if p->'product' is null then
            delete from private.woo_products wp where (wp.organization_id,wp.website_id,wp.connection_id,wp.product_id)
              =(tenant,site,store,(p->>'id')::bigint);
        else
            insert into private.woo_products as existing(organization_id,website_id,connection_id,product_id,product,price,max_price,stock,
                search_document,synced_at,generation,embedding)
            values(tenant,site,store,(p->>'id')::bigint,p->'product',(p->'product'->>'price')::numeric,
                (p->'product'->>'maxPrice')::numeric,p->'product'->>'stock',
                setweight(to_tsvector('pg_catalog.simple',coalesce(p->'product'->>'title','') || ' ' || coalesce(p->'product'->>'sku','')),'A') ||
                setweight(to_tsvector('pg_catalog.simple',coalesce(p->'product'->>'searchText','')),'B'),clock_timestamp(),j.generation,(p->>'vector')::extensions.vector(1536))
            on conflict(organization_id,website_id,connection_id,product_id) do update
            set product=excluded.product,price=excluded.price,max_price=excluded.max_price,stock=excluded.stock,
                search_document=excluded.search_document,synced_at=excluded.synced_at,generation=excluded.generation,
                embedding=coalesce(excluded.embedding,case when existing.product->>'embeddingText'=excluded.product->>'embeddingText'
                    then existing.embedding end);
        end if;
    end loop;
    if j.page>=total then
        if j.full_scan and not j.refresh_pending then
            delete from private.woo_products where (organization_id,website_id,connection_id)=(tenant,site,store) and generation<>j.generation;
        end if;
        update private.woo_connections set synced_at=clock_timestamp(),scan_started_at=j.started_at,
            full_sync_started_at=case when j.full_scan and not j.refresh_pending then j.started_at else full_sync_started_at end
            where (organization_id,website_id,id)=(tenant,site,store);
        update private.woo_jobs set state=case when refresh_pending then 'queued' else 'completed' end,
            due_at=case when refresh_pending then clock_timestamp()+interval '10 seconds'
                when c.interval_minutes>0 then clock_timestamp()+make_interval(mins=>c.interval_minutes) end,
            page=1,pages=null,started_at=null,attempts=0,lease=null,lease_until=null,error=null,full_scan=refresh_pending,refresh_pending=false
            where (organization_id,website_id,connection_id)=(tenant,site,store);
    else
        update private.woo_jobs set state='queued',due_at=clock_timestamp()+interval '1 second',page=j.page+1,pages=total,
            attempts=0,lease=null,lease_until=null,error=null where (organization_id,website_id,connection_id)=(tenant,site,store);
    end if;
    return true;
end;
$$;

create function public.woo_webhook(store uuid,operation text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.woo_connections;
begin
    if operation='secret' then
        select * into c from private.woo_connections where id=store and webhook_secret is not null;
        if not found then return null; end if;
        return jsonb_build_object('tenant',c.organization_id,'site',c.website_id,'secret',c.webhook_secret);
    end if;
    select * into c from private.woo_connections where id=store for update;
    if not found or operation<>'queue' or c.webhook_secret is null or c.webhook_secret is distinct from payload->>'envelope'
       then raise exception 'woo_delivery' using errcode='42501'; end if;
    -- Woo does not sign delivery headers or a timestamp. Deduplicate the signed body too.
    delete from private.woo_deliveries where received_at<clock_timestamp()-interval '7 days'
      and (organization_id,website_id,connection_id)=(c.organization_id,c.website_id,store);
    if (select count(*) from private.woo_deliveries where (organization_id,website_id,connection_id)
        =(c.organization_id,c.website_id,store))>=20000 then raise exception 'woo_rate' using errcode='54000'; end if;
    insert into private.woo_deliveries(organization_id,website_id,connection_id,digest,delivery)
    values(c.organization_id,c.website_id,store,payload->>'digest',payload->>'delivery') on conflict do nothing;
    if not found then return 'false'::jsonb; end if;
    -- Read current authoritative state on the next scan. Never apply webhook payload data.
    delete from private.woo_products where (organization_id,website_id,connection_id,product_id)
        =(c.organization_id,c.website_id,store,(payload->>'productId')::bigint);
    update private.woo_connections set last_webhook_at=clock_timestamp() where id=store;
    update private.woo_jobs set refresh_pending=state in ('running','queued') and started_at is not null,
        state=case when state='running' then state else 'queued' end,
        full_scan=case when started_at is null or state not in ('running','queued') then true else full_scan end,
        due_at=case when state='running' then due_at else clock_timestamp()+interval '10 seconds' end,
        started_at=case when state in ('running','queued') then started_at end,
        page=case when state in ('running','queued') then page else 1 end,
        pages=case when state in ('running','queued') then pages end,
        attempts=case when state in ('running','queued') then attempts else 0 end
        where (organization_id,website_id,connection_id)=(c.organization_id,c.website_id,store);
    return 'true'::jsonb;
end;
$$;

create function public.woo_widget(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,filters jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.woo_connections;
begin
    if not uses_live then return null; end if;
    perform private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    select wc.* into c from private.woo_connections wc join public.websites w
      on (w.organization_id,w.id)=(wc.organization_id,wc.website_id)
    where (wc.organization_id,wc.website_id,wc.chatbot_id,wc.origin)=(tenant,site,bot,request_origin)
      and split_part(w.url,'/',1)='https:' and lower(split_part(w.url,'/',3))=replace(wc.origin,'https://','');
    if not found then return null; end if;
    perform private.widget_charge('woo:'||sid::text,date_trunc('minute',clock_timestamp()),12);
    return jsonb_build_object('origin',c.origin,'currency',c.currency,'cards',c.cards,'cart',c.cart,'inStockOnly',c.in_stock_only,
        'orderTracking',c.order_tracking,'semanticAvailable',exists(select 1 from private.woo_products p
            where (p.organization_id,p.website_id,p.connection_id)=(tenant,site,c.id) and p.embedding is not null
              and not p.product_id=any(c.exclusions)), 'ids',coalesce((select jsonb_agg((p.product->>'id')::bigint)
            from private.woo_search(tenant,site,c.id,filters,true) p),'[]'::jsonb));
end;
$$;

revoke all on function private.woo_search(uuid,uuid,uuid,jsonb,boolean) from public,anon,authenticated,service_role;
revoke all on function public.woo_admin(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.woo_admin(uuid,uuid,text,jsonb) to authenticated;
revoke all on function public.woo_claim(uuid),public.woo_checkpoint(uuid,uuid,uuid,uuid,text,jsonb),
    public.woo_webhook(uuid,text,jsonb),public.woo_widget(uuid,uuid,uuid,uuid,text,boolean,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.woo_claim(uuid),public.woo_checkpoint(uuid,uuid,uuid,uuid,text,jsonb),
    public.woo_webhook(uuid,text,jsonb),public.woo_widget(uuid,uuid,uuid,uuid,text,boolean,jsonb) to service_role;

-- Embed only changed product text and only within an active worker lease.
create function public.woo_embed(tenant uuid,site uuid,store uuid,run uuid,operation text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.woo_connections; b public.chatbots; boundary timestamptz; mark uuid;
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
    if operation<>'reserve' or amount is null or amount not between 1 and 48000 or project_limit is null or
        project_limit not between 1 and 10000000 then raise exception 'woo_embedding' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    boundary := date_trunc('day',clock_timestamp(),'UTC');
    if exists(select 1 from private.ai_quota_totals(b.id,boundary) q
        where q.chatbot_accounted+amount>(b.published_ai->>'dailyTokens')::integer or q.project_accounted+amount>project_limit)
       or (select count(*) from private.chat_test_turns t where t.chatbot_id=b.id and t.operation='embedding'
           and t.created_at>clock_timestamp()-interval '1 minute')>=12 then
        raise exception 'woo_budget' using errcode='54000';
    end if;
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,status,reserved_tokens,operation)
    values(tenant,b.id,'00000000-0000-0000-0000-000000000000','pending',amount,'embedding') returning id into mark;
    return to_jsonb(mark);
end;
$$;
revoke all on function public.woo_embed(uuid,uuid,uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.woo_embed(uuid,uuid,uuid,uuid,text,jsonb) to service_role;
