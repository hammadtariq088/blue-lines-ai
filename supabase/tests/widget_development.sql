-- Run on a disposable migrated development database. All fixtures roll back.
begin;
insert into public.organizations(id,name) values
 ('a6222222-2222-4222-8222-222222222222','Widget fixture A'),
 ('b6222222-2222-4222-8222-222222222222','Widget fixture B');
insert into public.websites(id,organization_id,name,url) values
 ('a6333333-3333-4333-8333-333333333333','a6222222-2222-4222-8222-222222222222','Website A','https://host.example.org'),
 ('a7333333-3333-4333-8333-333333333333','a6222222-2222-4222-8222-222222222222','Other website','https://other.example.org'),
 ('b6333333-3333-4333-8333-333333333333','b6222222-2222-4222-8222-222222222222','Website B','https://host.example.org');
insert into public.chatbots(id,widget_public_id,organization_id,website_id,name,status,published_widget,published_ai,published_at,draft_widget,draft_ai)
values
 ('a6444444-4444-8444-8444-444444444444','a6455555-5555-8555-8555-555555555555',
  'a6222222-2222-4222-8222-222222222222','a6333333-3333-4333-8333-333333333333','A','active',
  '{"name":"Published A","domains":["host.example.org"],"language":"en","email":"","whatsapp":"","supportMessage":""}',
  '{"personality":"professional","instructions":"Never leak","dailyTokens":100000,"requestsPerMinute":4,"knowledgeSourceIds":["a6777777-7777-8777-8777-777777777777"]}',
  now(),'{"name":"Private draft"}','{"knowledgeSourceIds":["a6888888-8888-8888-8888-888888888888"]}'),
 ('b6444444-4444-8444-8444-444444444444','b6455555-5555-8555-8555-555555555555',
  'b6222222-2222-4222-8222-222222222222','b6333333-3333-4333-8333-333333333333','B','active',
  '{"name":"Published B","domains":["host.example.org"]}','{"dailyTokens":100000,"requestsPerMinute":4}',now(),null,null);
insert into public.knowledge_sources(id,organization_id,website_id,chatbot_id,kind,source_type,title,status)
values
 ('a6777777-7777-8777-8777-777777777777','a6222222-2222-4222-8222-222222222222','a6333333-3333-4333-8333-333333333333',
  'a6444444-4444-8444-8444-444444444444','text','manual','Published reference','ready'),
 ('a6888888-8888-8888-8888-888888888888','a6222222-2222-4222-8222-222222222222','a6333333-3333-4333-8333-333333333333',
  'a6444444-4444-8444-8444-444444444444','text','manual','Draft reference','ready');
insert into public.documents(id,organization_id,knowledge_source_id,title,embedding_model)
values
 ('a6999999-9999-8999-8999-999999999999','a6222222-2222-4222-8222-222222222222','a6777777-7777-8777-8777-777777777777','Published reference','fixture-model'),
 ('a6000000-0000-8000-8000-000000000000','a6222222-2222-4222-8222-222222222222','a6888888-8888-8888-8888-888888888888','Draft reference','fixture-model');
insert into public.document_chunks(organization_id,document_id,content,embedding,chunk_index)
select d.organization_id,d.id,d.title,('[1,' || repeat('0,',1534) || '0]')::extensions.vector(1536),0
from public.documents d where id in ('a6999999-9999-8999-8999-999999999999','a6000000-0000-8000-8000-000000000000');

set local role service_role;
do $$
declare
    base uuid := 'a6455555-5555-8555-8555-555555555555'; host text := 'host.example.org'; origin text := 'https://host.example.org';
    tenant uuid := 'a6222222-2222-4222-8222-222222222222'; site uuid := 'a6333333-3333-4333-8333-333333333333';
    bot uuid := 'a6444444-4444-8444-8444-444444444444'; anon_hash text := repeat('a',64);
    one uuid; two uuid; other uuid; mark uuid; raw jsonb; vector text := '[1,' || repeat('0,',1534) || '0]';
begin
    raw := public.widget_connection_status(base,host);
    if raw->>'name' is distinct from 'Published A'
       or public.widget_connection_status(base,'other.example.org') is not null
       or has_function_privilege('authenticated','public.widget_connection_status(uuid,text)','EXECUTE')
       or has_function_privilege('anon','public.widget_connection_status(uuid,text)','EXECUTE') then
        raise exception 'Widget connection status is not restricted to published hostname and service callers';
    end if;
    begin
        perform public.widget_open(base,'https://evil.example.org','evil.example.org',anon_hash,false);
        raise exception 'Bad origin accepted';
    exception when no_data_found then null; end;
    raw := public.widget_open(base,origin,host,anon_hash,true);
    if raw->'widget'->>'name' <> 'Published A' or raw ? 'published_ai' or raw ? 'draft_widget' then
        raise exception 'Published config isolation failed';
    end if;
    one := (raw->>'session')::uuid;
    two := (public.widget_open(base,origin,host,anon_hash,true)->>'session')::uuid;
    other := (public.widget_open('b6455555-5555-8555-8555-555555555555',origin,host,anon_hash,true)->>'session')::uuid;
    begin
        perform public.widget_session(other,tenant,site,bot,origin,true,'history');
        raise exception 'Cross-tenant session matched';
    exception when no_data_found then null; end;
    raw := public.widget_begin(one,tenant,site,bot,origin,true,anon_hash,'Hello',512,1);
    if raw->'settings' ?| array['knowledgeDailyTokens','catalogDailyTokens','monthlyUsd','knowledgeSourceIds']
       or raw#>>'{settings,personality}' is distinct from 'professional' then
        raise exception 'Legacy widget settings projection changed';
    end if;
    mark := (raw->>'turn')::uuid;
    begin
        perform public.widget_reserve(one,tenant,site,bot,origin,true,mark,100000,null,'embedding');
        raise exception 'Widget query exceeded the daily chat limit';
    exception when program_limit_exceeded then
        if sqlerrm <> 'ai_chat_daily_tokens' then raise; end if;
    end;
    perform public.ai_finish_unpublished('b6222222-2222-4222-8222-222222222222',bot,one,mark,
        '{"inputTokens":0,"outputTokens":0,"singleAttempt":true}');
    raw := public.widget_search(one,tenant,site,bot,origin,true,vector,'fixture-model',0.8);
    if jsonb_array_length(raw)<>1 or raw->0->>'title'<>'Published reference' then raise exception 'Published RAG selection failed'; end if;
    vector := '[0,1,' || repeat('0,',1533) || '0]';
    raw := public.widget_hybrid_search(one,tenant,site,bot,origin,true,vector,'Published reference','fixture-model',0.8);
    if jsonb_array_length(raw)<>1 or raw->0->>'title'<>'Published reference' then raise exception 'Published keyword selection failed'; end if;
    if public.widget_hybrid_search(one,tenant,site,bot,origin,true,vector,'Draft reference','fixture-model',0.8)<>'[]'::jsonb then
        raise exception 'Hybrid widget search returned a private draft source';
    end if;
    begin
        perform public.widget_finish(two,tenant,site,bot,origin,true,mark,'completed','Wrong session','{}');
        raise exception 'A second session finalized another turn';
    exception when no_data_found then null; end;
    perform public.widget_finish(one,tenant,site,bot,origin,true,mark,'completed','Reply','{"inputTokens":2,"outputTokens":3,"singleAttempt":true}');
    if jsonb_array_length(public.widget_session(one,tenant,site,bot,origin,true,'history')->'messages')<>2
       or jsonb_array_length(public.widget_session(two,tenant,site,bot,origin,true,'history')->'messages')<>0 then
        raise exception 'Transcript isolation failed';
    end if;
    perform public.widget_session(one,tenant,site,bot,origin,true,'close');
    raw := public.widget_submit(two,tenant,site,bot,origin,true,false,base,anon_hash,'Retry fixture',512);
    mark := (raw->>'turn')::uuid;
    perform public.widget_finish(two,tenant,site,bot,origin,true,mark,'failed',null,'{"singleAttempt":true}');
    if public.widget_submit(two,tenant,site,bot,origin,true,false,base,anon_hash,'Retry fixture',512)
        is distinct from '{"duplicate":true}'::jsonb or
        public.widget_submit(two,tenant,site,bot,origin,true,false,null,anon_hash,'Retry fixture',512)
        is distinct from '{"duplicate":true}'::jsonb or
        jsonb_array_length(public.widget_session(two,tenant,site,bot,origin,true,'history')->'messages')<>1 then
        raise exception 'A failed message was submitted twice';
    end if;
    begin
        perform public.widget_session(one,tenant,site,bot,origin,true,'history');
        raise exception 'Closed widget session was replayed';
    exception when no_data_found then null; end;
end;
$$;

set local role anon;
do $$ begin
    begin
        perform public.widget_open(null,null,null,null,false);
        raise exception 'Anonymous database RPC access granted';
    exception when insufficient_privilege then null; end;
end $$;
rollback;
