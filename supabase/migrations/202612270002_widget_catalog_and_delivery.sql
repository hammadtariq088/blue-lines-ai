-- Keep request keys only for the lifetime of the scoped visitor session.
create table private.widget_requests (
    organization_id uuid not null,
    session_id uuid not null,
    request_id uuid not null,
    primary key (organization_id,session_id,request_id),
    foreign key (organization_id,session_id) references private.widget_sessions(organization_id,id) on delete cascade
);
alter table private.widget_requests enable row level security;
revoke all on private.widget_requests from public,anon,authenticated,service_role;

-- Check delivery before either begin path writes a message or reserves tokens.
create function public.widget_submit(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    support boolean,request_id uuid,fingerprint text,message text,output_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare response jsonb;
begin
    if not uses_live or uses_live is null or support is null then raise exception 'widget_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
    perform private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    if request_id is not null then
        if exists(select 1 from private.widget_requests r where r.organization_id=tenant and r.session_id=sid
            and r.request_id=widget_submit.request_id) then
            return '{"duplicate":true}';
        end if;
    elsif exists(
        -- Older clients have no delivery key. Only suppress immediate retries of the
        -- last failed AI message, preserving intentional repeats after a successful reply.
        select 1 from (
            select m.role,m.content from private.widget_messages m
            where m.organization_id=tenant and m.session_id=sid order by m.created_at desc,m.id desc limit 1
        ) last_message
        cross join lateral (
            select t.status,t.created_at from private.chat_test_turns t
            where t.organization_id=tenant and t.chatbot_id=bot and t.conversation_id=sid and t.operation='chat'
            order by t.created_at desc,t.id desc limit 1
        ) last_turn
        where last_message.role='user' and last_message.content=message
          and last_turn.status in ('failed','timeout','cancelled')
          and last_turn.created_at>clock_timestamp()-interval '90 seconds'
          and not exists(select 1 from public.conversations c where c.organization_id=tenant and c.id=sid
            and c.chatbot_id=bot and c.handling<>'ai')
    ) then return '{"duplicate":true}';
    end if;
    if support then
        response := public.support_widget(sid,tenant,site,bot,request_origin,uses_live,'begin',
            jsonb_build_object('message',message,'fingerprint',fingerprint,'outputLimit',output_limit));
    else
        response := public.widget_begin(sid,tenant,site,bot,request_origin,uses_live,fingerprint,message,output_limit,null);
    end if;
    if request_id is not null and (response ? 'turn' or response ? 'handling') then
        insert into private.widget_requests(organization_id,session_id,request_id) values(tenant,sid,request_id);
    end if;
    return response;
end;
$$;
revoke all on function public.widget_submit(uuid,uuid,uuid,uuid,text,boolean,boolean,uuid,text,text,integer)
    from public,anon,authenticated;
grant execute on function public.widget_submit(uuid,uuid,uuid,uuid,text,boolean,boolean,uuid,text,text,integer) to service_role;


-- Public pages contain three candidates and one lookahead. Staff pagination remains at 25.
create or replace function private.woo_search(tenant uuid,site uuid,store uuid,filters jsonb,public_search boolean)
returns table(product jsonb, synced_at timestamptz, rank real)
language sql stable set search_path='' as $$
    with terms as (select plainto_tsquery('pg_catalog.simple',left(coalesce(filters->>'q',''),160)) as q,
        plainto_tsquery('pg_catalog.english',left(coalesce(filters->>'q',''),160)) as title_query,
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
      and (coalesce(filters->>'q','')='' or lower(p.product->>'sku')=lower(filters->>'q')
           or exists(select 1 from jsonb_array_elements(p.product->'variations') v where lower(v->>'sku')=lower(filters->>'q'))
           or ((not public_search or not coalesce((filters->>'exactSku')::boolean,false)) and (
               p.search_document @@ terms.q or (p.embedding operator(extensions.<=>) terms.vector)<0.55
               or (public_search and to_tsvector('pg_catalog.english',p.product->>'title') @@ terms.title_query)
               or (public_search and exists(select 1 from jsonb_array_elements_text(p.product->'categories') cat
                    where lower(cat.value)=lower(filters->>'q'))))))
      and (filters->>'currency' is null or p.product->>'currency'=filters->>'currency')
      and (filters->>'stock' is null or p.stock=filters->>'stock'
           or (public_search and filters->>'stock'='instock' and p.stock='onbackorder'))
      and (filters->>'category' is null or exists(select 1 from jsonb_array_elements_text(p.product->'categories') as category(value)
          where lower(category.value)=lower(filters->>'category')))
      and (filters->>'attribute' is null or exists(select 1 from jsonb_array_elements_text(p.product->'attributes') as attribute(value)
          where lower(attribute.value)=lower(filters->>'attribute')))
      and (filters->>'maxPrice' is null or (case when public_search then p.max_price else p.price end) <= (filters->>'maxPrice')::numeric)
      and (filters->>'minPrice' is null or (case when public_search then p.price else p.max_price end) >= (filters->>'minPrice')::numeric)
      and (not (filters ? 'skuList') or exists(select 1 from jsonb_array_elements_text(filters->'skuList') as item(value)
          where lower(p.product->>'sku')=lower(item.value) or exists(
              select 1 from jsonb_array_elements(p.product->'variations') v where lower(v->>'sku')=lower(item.value))))
      and (not (filters ? 'relatedSku') or p.product_id in (
          select value::bigint from private.woo_products related
          cross join lateral jsonb_array_elements_text(related.product->'relatedIds')
          where (related.organization_id,related.website_id,related.connection_id)=(tenant,site,store)
            and not related.product_id=any(c.exclusions) and related.synced_at>now()-interval '8 days'
            and (not public_search or not c.in_stock_only or related.stock in ('instock','onbackorder'))
            and lower(related.product->>'sku')=lower(filters->>'relatedSku')))
      and (not (filters ? 'ids') or p.product_id in (select value::bigint from jsonb_array_elements_text(filters->'ids')))
    order by
        case when public_search and filters->>'sort'='priceAsc' then p.price end asc nulls last,
        case when public_search and filters->>'sort'='priceDesc' then p.max_price end desc nulls last,
        case when public_search and filters->>'sort'='name' then lower(p.product->>'title') end asc nulls last,
        3 desc,p.product_id
    limit case when public_search then 4 else 26 end
    offset (greatest(1,least(500,coalesce((filters->>'page')::integer,1)))-1)
        * case when public_search then 3 else 25 end;
$$;

create or replace function public.woo_widget(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,filters jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.woo_connections; ids bigint[];
begin
    if not uses_live then return null; end if;
    perform private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    select wc.* into c from private.woo_connections wc join public.websites w
      on (w.organization_id,w.id)=(wc.organization_id,wc.website_id)
    where (wc.organization_id,wc.website_id,wc.chatbot_id,wc.origin)=(tenant,site,bot,request_origin)
      and split_part(w.url,'/',1)='https:' and lower(split_part(w.url,'/',3))=replace(wc.origin,'https://','');
    if not found then return null; end if;
    perform private.widget_charge('woo:'||sid::text,date_trunc('minute',clock_timestamp()),12);
    select array_agg((p.product->>'id')::bigint order by p.ordinality) into ids
    from private.woo_search(tenant,site,c.id,filters,true) with ordinality p;
    return jsonb_build_object('origin',c.origin,'currency',c.currency,'cards',c.cards,'cart',c.cart,'inStockOnly',c.in_stock_only,
        'orderTracking',c.order_tracking,'semanticAvailable',exists(select 1 from private.woo_products p
            where (p.organization_id,p.website_id,p.connection_id)=(tenant,site,c.id) and p.embedding is not null
              and not p.product_id=any(c.exclusions)), 'ids',coalesce(to_jsonb(ids[1:3]),'[]'::jsonb),
            'hasMore',coalesce(cardinality(ids)>3,false) and coalesce((filters->>'page')::integer,1)<500);
end;
$$;
