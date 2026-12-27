begin;
insert into auth.users(id,email) values
 ('99000000-0000-4000-8000-000000000001','woo-owner@example.invalid'),
 ('99000000-0000-4000-8000-000000000002','woo-other@example.invalid');
insert into public.organizations(id,name) values
 ('99100000-0000-4000-8000-000000000001','Woo fixture'),
 ('99100000-0000-4000-8000-000000000002','Other fixture');
insert into public.organization_members(organization_id,user_id,role) values
 ('99100000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000001','organization_owner'),
 ('99100000-0000-4000-8000-000000000002','99000000-0000-4000-8000-000000000002','organization_owner');
insert into public.websites(id,organization_id,name,url) values
 ('99200000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001','Fixture site','https://woo.example.com'),
 ('99200000-0000-4000-8000-000000000002','99100000-0000-4000-8000-000000000002','Other site','https://other.example.com');
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
do $$
declare tenant uuid := '99100000-0000-4000-8000-000000000001'; site uuid := '99200000-0000-4000-8000-000000000001';
    store uuid := '99300000-0000-4000-8000-000000000001'; status jsonb;
begin
    perform public.woo_admin(tenant,site,'connect',jsonb_build_object('id',store,'name','Fixture store',
        'origin','https://woo.example.com','originHost','woo.example.com','currency','PKR','credentials','v1.fixture'));
    perform public.woo_admin(tenant,site,'webhook',jsonb_build_object('id',store,'secret','v1.hook'));
    perform public.woo_admin(tenant,site,'queue',jsonb_build_object('id',store,'full',true));
    status := public.woo_admin(tenant,site,'status','{}');
    if status::text like '%v1.%' or status#>>'{job,state}' is distinct from 'queued' then
        raise exception 'Management returned a secret or failed to queue';
    end if;
    if has_function_privilege('authenticated','public.woo_claim(uuid)','execute')
        or has_function_privilege('anon','public.woo_admin(uuid,uuid,text,jsonb)','execute')
        or has_table_privilege('authenticated','private.woo_connections','select') then
        raise exception 'WooCommerce grants exposed private data';
    end if;
    perform set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000002',true);
    begin
        perform public.woo_admin(tenant,site,'status','{}');
        raise exception 'Other tenant can read the connection';
    exception when insufficient_privilege then null; end;
    perform set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
    begin
        perform public.woo_admin(tenant,'99200000-0000-4000-8000-000000000002','status','{}');
        raise exception 'Other tenant website is accessible';
    exception when no_data_found then null; end;
end $$;
set local role service_role;
do $$
declare tenant uuid := '99100000-0000-4000-8000-000000000001'; site uuid := '99200000-0000-4000-8000-000000000001';
    store uuid := '99300000-0000-4000-8000-000000000001'; run uuid := gen_random_uuid();
    verified jsonb; page jsonb := '{"page":1,"pages":1,"rows":[{"id":42,"product":{"id":42,"title":"Pink salt",
      "sku":"SALT-1","searchText":"Pink salt fine","categories":["Cooking"],"attributes":["fine"],"variations":[],
      "price":"250.25","maxPrice":"250.25","stock":"instock","currency":"PKR"}}]}';
begin
    verified := public.woo_claim(run);
    if verified->>'id' is distinct from store::text or public.woo_claim(gen_random_uuid()) is not null then
        raise exception 'Active lease was claimed again';
    end if;
    if public.woo_checkpoint(tenant,site,store,gen_random_uuid(),'page',page) then raise exception 'Invalid lease wrote catalog'; end if;
    if not public.woo_checkpoint(tenant,site,store,run,'page',page) then raise exception 'Valid lease could not commit'; end if;
end $$;
set local role authenticated;
do $$
declare tenant uuid := '99100000-0000-4000-8000-000000000001'; site uuid := '99200000-0000-4000-8000-000000000001';
    store uuid := '99300000-0000-4000-8000-000000000001'; catalog jsonb;
begin
    catalog := public.woo_admin(tenant,site,'catalog',jsonb_build_object('id',store,'q','SALT-1','maxPrice','250.25'));
    if catalog#>>'{0,product,id}' is distinct from '42' then raise exception 'Exact SKU and price match failed'; end if;
    catalog := public.woo_admin(tenant,site,'catalog',jsonb_build_object('id',store,'q','pink salt','maxPrice','250.24'));
    if catalog is distinct from '[]'::jsonb then raise exception 'Numeric budget filter rounded up'; end if;
end $$;
set local role service_role;
do $$
declare store uuid := '99300000-0000-4000-8000-000000000001';
    hook jsonb := jsonb_build_object('envelope','v1.hook','productId',42,'digest',repeat('a',64),'delivery','fixture');
begin
    if public.woo_webhook(store,'queue',hook) is distinct from 'true'::jsonb
        or public.woo_webhook(store,'queue',hook || '{"delivery":"second-id"}') is distinct from 'false'::jsonb then
        raise exception 'Signed-body delivery deduplication failed';
    end if;
end $$;
set local role authenticated;
do $$
declare tenant uuid := '99100000-0000-4000-8000-000000000001'; site uuid := '99200000-0000-4000-8000-000000000001';
    store uuid := '99300000-0000-4000-8000-000000000001';
begin
    if public.woo_admin(tenant,site,'catalog',jsonb_build_object('id',store)) is distinct from '[]'::jsonb then
        raise exception 'Changed product remained in search before reconciliation';
    end if;
    perform public.woo_admin(tenant,site,'cancel',jsonb_build_object('id',store));
end $$;
set local role service_role;
do $$ begin
    if public.woo_claim(gen_random_uuid()) is not null then raise exception 'Cancelled job was claimed'; end if;
end $$;
reset role;
insert into public.chatbots(id,organization_id,website_id,name,status,published_at,published_widget,published_ai) values
 ('99400000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001',
  '99200000-0000-4000-8000-000000000001','Woo fixture','active',now(),'{}','{}');
update private.woo_connections set chatbot_id='99400000-0000-4000-8000-000000000001';
update private.woo_connections set exclusions='{47}' where id='99300000-0000-4000-8000-000000000001';
insert into private.woo_products(organization_id,website_id,connection_id,product_id,product,price,max_price,stock,
    search_document,synced_at,generation)
select organization_id,website_id,id,n,jsonb_build_object('id',n,'title','Fixture '||n,'currency',currency,
    'sku','SKU-'||n,'categories',jsonb_build_array('Tools'),'variations','[]'::jsonb),n,n,
    case when n=48 then 'outofstock' else 'instock' end,to_tsvector('simple','Fixture '||n),
    case when n=49 then now()-interval '9 days' else now() end,gen_random_uuid()
from private.woo_connections cross join generate_series(42,49) n where id='99300000-0000-4000-8000-000000000001';
insert into private.widget_sessions(id,organization_id,website_id,chatbot_id,origin,live,published_at) values
 ('99500000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001',
  '99200000-0000-4000-8000-000000000001','99400000-0000-4000-8000-000000000001','https://woo.example.com',true,now());
insert into private.chat_test_turns(id,organization_id,chatbot_id,conversation_id,status,reserved_tokens,operation) values
 ('99600000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001',
  '99400000-0000-4000-8000-000000000001','99500000-0000-4000-8000-000000000001','completed',400,'chat');
set local role service_role;
do $$
declare tenant uuid := '99100000-0000-4000-8000-000000000001'; site uuid := '99200000-0000-4000-8000-000000000001';
    bot uuid := '99400000-0000-4000-8000-000000000001'; sid uuid := '99500000-0000-4000-8000-000000000001';
    ref jsonb := '{"turn":"99600000-0000-4000-8000-000000000001"}'; origin text := 'https://woo.example.com'; page jsonb;
begin
    page := public.woo_widget(sid,tenant,site,bot,origin,true,'{"q":"","page":1,"sort":"priceDesc"}');
    if page->'ids' is distinct from '[46,45,44]' or page->'hasMore' is distinct from 'true' then
        raise exception 'First public page incorrect';
    end if;
    page := public.woo_widget(sid,tenant,site,bot,origin,true,'{"q":"","page":2,"sort":"priceDesc"}');
    if page->'ids' is distinct from '[43,42]' or page->'hasMore' is distinct from 'false' then
        raise exception 'Second public page incorrect';
    end if;
    page := public.woo_widget(sid,tenant,site,bot,origin,true,'{"q":"","category":"Tools","maxPrice":"43","stock":"instock"}');
    if page->'ids' is distinct from '[42,43]' then raise exception 'Price and category filters failed'; end if;
    page := public.woo_widget(sid,tenant,site,bot,origin,true,'{"q":"SKU-42","exactSku":true}');
    if page->'ids' is distinct from '[42]' then raise exception 'SKU match failed'; end if;
    page := public.woo_widget(sid,tenant,site,bot,origin,true,'{"q":"fixtures 42"}');
    if page->'ids' is distinct from '[42]' then raise exception 'Plural product name did not match'; end if;
    if public.woo_activity(sid,tenant,site,bot,origin,true,'reply',ref || '{"searched":true,"products":[42],"checkout":true}') then
        raise exception 'Shopping analytics recorded before consent';
    end if;
    perform public.woo_activity(sid,tenant,site,bot,origin,true,'consent','{"enabled":true}');
    for i in 1..2 loop
        perform public.woo_activity(sid,tenant,site,bot,origin,true,'reply',ref || '{"searched":true,"products":[42],"checkout":true}');
        perform public.woo_activity(sid,tenant,site,bot,origin,true,'display',ref);
        perform public.woo_activity(sid,tenant,site,bot,origin,true,'click',ref || '{"product":42}');
        perform public.woo_activity(sid,tenant,site,bot,origin,true,'click',ref || '{"product":43}');
        perform public.woo_activity(sid,tenant,site,bot,origin,true,'checkout',ref);
    end loop;
    begin
        perform public.woo_widget(sid,tenant,site,bot,'https://other.example.com',true,'{}');
        raise exception 'Other origin used a shopping session';
    exception when no_data_found then null; end;
end $$;
set local role authenticated;
do $$
declare tenant uuid := '99100000-0000-4000-8000-000000000001'; result jsonb;
begin
    result := public.woo_analytics(tenant,null,null,current_date-1,current_date+1);
    if result->>'searches' is distinct from '1' or result->>'impressions' is distinct from '1'
        or result->>'clicks' is distinct from '1' or result->>'checkoutClicks' is distinct from '1'
        or result->'verifiedOrders' is distinct from 'null'::jsonb then
        raise exception 'Duplicate, unissued product, or unverified revenue entered metrics';
    end if;
end $$;
rollback;
