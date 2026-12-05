begin;
insert into auth.users(id,email) values
 ('ae111111-1111-4111-8111-111111111111','prod-owner@example.invalid'),
 ('be111111-1111-4111-8111-111111111111','prod-outside@example.invalid');
insert into public.organizations(id,name) values ('ae222222-2222-4222-8222-222222222222','Production fixture');
insert into public.organization_members(organization_id,user_id,role) values
 ('ae222222-2222-4222-8222-222222222222','ae111111-1111-4111-8111-111111111111','organization_owner');
insert into public.websites(id,organization_id,name,url) values
 ('ae333333-3333-4333-8333-333333333333','ae222222-2222-4222-8222-222222222222','Production website','https://prod.example.invalid'),
 ('be333333-3333-4333-8333-333333333333','ae222222-2222-4222-8222-222222222222','Other website','https://other.example.invalid');
insert into public.chatbots(id,organization_id,website_id,name) values
 ('ae444444-4444-4444-8444-444444444444','ae222222-2222-4222-8222-222222222222','ae333333-3333-4333-8333-333333333333','Production fixture');

set local role anon;
do $$ begin
    if public.deployment_readiness() is distinct from 1536
        or has_function_privilege('anon','public.manage_knowledge_source(uuid,uuid,uuid,text,jsonb)','EXECUTE')
        or has_function_privilege('anon','public.manage_test_conversation(uuid,uuid,uuid,uuid,text)','EXECUTE') then
        raise exception 'Invalid anonymous deployment grants';
    end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','ae111111-1111-4111-8111-111111111111',true);
do $$
declare tenant uuid := 'ae222222-2222-4222-8222-222222222222';
    site uuid := 'ae333333-3333-4333-8333-333333333333';
    bot uuid := 'ae444444-4444-4444-8444-444444444444';
    source uuid := 'ae555555-5555-4555-8555-555555555555';
    other_site uuid := 'be333333-3333-4333-8333-333333333333';
    result jsonb; thread uuid; attachment text;
begin
    result := public.manage_knowledge_source(tenant,site,source,'create',jsonb_build_object('bot',bot,'type','txt','title','Private attachment'));
    attachment := result->>'path';
    if attachment is distinct from tenant::text || '/' || site::text || '/' || source::text || '.txt' then
        raise exception 'Attachment path scope failed';
    end if;
    begin
        perform public.manage_knowledge_source(tenant,site,source,'uploaded','{}');
        raise exception 'Missing attachment marked ready';
    exception when invalid_parameter_value then null; end;
    begin
        insert into storage.objects(bucket_id,name) values ('knowledge-documents','outside.txt');
        raise exception 'Unscoped attachment insert accepted';
    exception when insufficient_privilege then null; end;
    insert into storage.objects(bucket_id,name) values ('knowledge-documents',attachment);
    perform public.manage_knowledge_source(tenant,site,source,'uploaded','{}');
    if exists(select 1 from storage.objects o where o.bucket_id='knowledge-documents' and o.name=attachment) then
        raise exception 'Private attachment exposed';
    end if;
    begin
        perform public.manage_knowledge_source(tenant,site,source,'queue','{}');
        raise exception 'Authenticated caller bypassed the ingestion gate';
    exception when invalid_parameter_value then null; end;
    begin
        perform public.manage_knowledge_source(tenant,other_site,source,'detail','{}');
        raise exception 'Source visible from another website';
    exception when no_data_found then null; end;
    thread := (public.manage_test_conversation(tenant,site,bot,null,'create_thread')->>'id')::uuid;
    perform set_config('request.jwt.claim.sub','be111111-1111-4111-8111-111111111111',true);
    begin
        perform public.manage_test_conversation(tenant,site,bot,thread,'close_thread');
        raise exception 'Outsider closed a private test conversation';
    exception when insufficient_privilege then null; end;
    begin
        perform public.manage_knowledge_source(tenant,site,source,'delete','{}');
        raise exception 'Outsider deleted knowledge';
    exception when insufficient_privilege then null; end;
    perform set_config('request.jwt.claim.sub','ae111111-1111-4111-8111-111111111111',true);
    perform public.manage_test_conversation(tenant,site,bot,thread,'close_thread');
    perform public.manage_knowledge_source(tenant,site,source,'delete','{}');
end $$;
rollback;
