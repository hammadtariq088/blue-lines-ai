-- Fixture assertions for a disposable migrated Supabase database.
begin;
insert into auth.users(id,email) values
 ('a4111111-1111-4111-8111-111111111111','knowledge-a@example.invalid'),
 ('b4111111-1111-4111-8111-111111111111','knowledge-b@example.invalid'),
 ('c4111111-1111-4111-8111-111111111111','knowledge-co-admin@example.invalid');
insert into public.organizations(id,name) values
 ('a4222222-2222-4222-8222-222222222222','Knowledge fixture A'),
 ('b4222222-2222-4222-8222-222222222222','Knowledge fixture B');
insert into public.organization_members(organization_id,user_id,role) values
 ('a4222222-2222-4222-8222-222222222222','a4111111-1111-4111-8111-111111111111','organization_owner'),
 ('a4222222-2222-4222-8222-222222222222','c4111111-1111-4111-8111-111111111111','organization_admin'),
 ('b4222222-2222-4222-8222-222222222222','b4111111-1111-4111-8111-111111111111','organization_owner');
insert into public.websites(id,organization_id,name,url) values
 ('a4333333-3333-4333-8333-333333333333','a4222222-2222-4222-8222-222222222222','Authorized site','https://kn-a.example'),
 ('a4433333-3333-4333-8333-333333333333','a4222222-2222-4222-8222-222222222222','Separate site','https://kn-aa.example'),
 ('b4333333-3333-4333-8333-333333333333','b4222222-2222-4222-8222-222222222222','Separate tenant','https://kn-b.example');
insert into public.chatbots(id,organization_id,website_id,name,configuration) values
 ('a4444444-4444-8444-8444-444444444444','a4222222-2222-4222-8222-222222222222','a4333333-3333-4333-8333-333333333333','Authorized bot','{"internalChat":{"dailyTokens":100000,"requestsPerMinute":3}}'),
 ('a5444444-4444-8444-8444-444444444444','a4222222-2222-4222-8222-222222222222','a4333333-3333-4333-8333-333333333333','Separate bot','{}'),
 ('a6444444-4444-8444-8444-444444444444','a4222222-2222-4222-8222-222222222222','a4433333-3333-4333-8333-333333333333','Other website bot','{}'),
 ('b4444444-4444-8444-8444-444444444444','b4222222-2222-4222-8222-222222222222','b4333333-3333-4333-8333-333333333333','Other tenant bot','{}');
insert into public.conversations(id,organization_id,chatbot_id,internal_user_id) values
 ('a4555555-5555-8555-8555-555555555555','a4222222-2222-4222-8222-222222222222','a4444444-4444-8444-8444-444444444444','a4111111-1111-4111-8111-111111111111');

-- Seed matching vectors at every forbidden scope to catch missing predicates.
do $$
declare b record; k uuid; d uuid; v text := '[1,' || repeat('0,',1534) || '0]';
begin
    for b in select * from public.chatbots where id in ('a5444444-4444-8444-8444-444444444444','a6444444-4444-8444-8444-444444444444','b4444444-4444-8444-8444-444444444444') loop
        insert into public.knowledge_sources(organization_id,website_id,chatbot_id,kind,source_type,title,status)
        values(b.organization_id,b.website_id,b.id,'text','manual','Excluded','ready') returning id into k;
        insert into public.documents(organization_id,knowledge_source_id,title,embedding_model)
        values(b.organization_id,k,'Excluded','fixture-model') returning id into d;
        insert into public.document_chunks(organization_id,document_id,content,embedding,chunk_index)
        values(b.organization_id,d,'Wrong scope',v::extensions.vector(1536),0);
    end loop;
end;
$$;

set local role service_role;
do $$
declare
    reserve_signature text := 'public.knowledge_reserve(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text)';
    tenant uuid := 'a4222222-2222-4222-8222-222222222222';
    site uuid := 'a4333333-3333-4333-8333-333333333333';
    actor uuid := 'a4111111-1111-4111-8111-111111111111';
    bot uuid := 'a4444444-4444-8444-8444-444444444444';
    thread uuid := 'a4555555-5555-8555-8555-555555555555';
    source uuid := 'a4666666-6666-8666-8666-666666666666';
    run uuid := gen_random_uuid(); job uuid; mark uuid; matches jsonb;
    v text := '[1,' || repeat('0,',1534) || '0]';
begin
    if not has_function_privilege('service_role',reserve_signature,'EXECUTE')
       or has_function_privilege('authenticated',reserve_signature,'EXECUTE')
       or has_function_privilege('anon',reserve_signature,'EXECUTE') then
        raise exception 'Unexpected reservation RPC grants';
    end if;
    if public.knowledge_dimensions() <> 1536 then raise exception 'Unexpected embedding dimensions'; end if;
    begin
        perform public.knowledge_manage(tenant,site,actor,'create',source,jsonb_build_object('bot','a6444444-4444-8444-8444-444444444444','type','manual','title','Wrong site','text','Text'));
        raise exception 'Expected cross-website assignment denial';
    exception when invalid_parameter_value then null; end;
    perform public.knowledge_manage(tenant,site,actor,'create',source,jsonb_build_object('bot',bot,'type','manual','title','Authorized file','text','Support is available Monday.'));
    job := (public.knowledge_manage(tenant,site,actor,'queue',source,'{}')->>'jobId')::uuid;
    perform public.knowledge_work(job,run,'claim','{}');
    begin
        perform public.knowledge_reserve(tenant,site,'c4111111-1111-4111-8111-111111111111',bot,null,job,run,100,100000,'embedding');
        raise exception 'Expected reservation denial for a different authorized actor';
    exception when lock_not_available then null; end;
    begin
        perform public.knowledge_reserve(tenant,site,actor,bot,null,job,gen_random_uuid(),100,100000,'embedding');
        raise exception 'Expected reservation denial for a different lease';
    exception when lock_not_available then null; end;
    begin
        perform public.knowledge_reserve(tenant,site,actor,bot,null,job,run,100,1,'embedding');
        raise exception 'Expected project embedding budget denial';
    exception when program_limit_exceeded then
        if sqlerrm <> 'knowledge_project_budget_exhausted' then raise; end if;
    end;
    begin
        perform public.knowledge_reserve(tenant,site,actor,bot,null,job,run,100001,1000000,'embedding');
        raise exception 'Expected chatbot embedding budget denial';
    exception when program_limit_exceeded then
        if sqlerrm <> 'knowledge_chatbot_budget_exhausted' then raise; end if;
    end;
    begin
        perform public.knowledge_reserve(tenant,site,actor,bot,null,job,run,100001,100000,'embedding');
        raise exception 'Expected denial by both daily budgets';
    exception when program_limit_exceeded then
        if sqlerrm <> 'knowledge_both_budgets_exhausted' then raise; end if;
    end;
    mark := public.knowledge_reserve(tenant => tenant,site => site,actor => actor,bot => bot,thread => null,
        job => job,run => run,amount => 100,project_limit => 100000,mode => 'embedding');
    if mark is null then raise exception 'Expected a reservation for the authorized actor with the active lease'; end if;
    perform public.knowledge_embed_finish(mark,'{"model":"fixture-model","inputTokens":12}');
    begin
        perform public.knowledge_reserve(tenant,site,actor,bot,null,job,run,1,100,'embedding');
        raise exception 'Expected the finalized hold to still count against the project budget';
    exception when program_limit_exceeded then
        if sqlerrm <> 'knowledge_project_budget_exhausted' then raise; end if;
    end;
    for batch in 1..11 loop
        perform public.knowledge_reserve(tenant,site,actor,bot,null,job,run,1,100000,'embedding');
    end loop;
    begin
        perform public.knowledge_reserve(tenant,site,actor,bot,null,job,run,1,100000,'embedding');
        raise exception 'Expected embedding rate denial';
    exception when program_limit_exceeded then
        if sqlerrm <> 'knowledge_embedding_rate_exhausted' then raise; end if;
    end;
    perform public.knowledge_work(job,run,'commit',jsonb_build_object('model','fixture-model','documents',jsonb_build_array(
        jsonb_build_object('title','Authorized file','hash','fixture-hash','signature','fixture-signature','url','https://kn-a.example/help',
        'chunks',jsonb_build_array(jsonb_build_object('text','Support is available Monday.','index',0,'vector',v::jsonb))))));
    matches := public.knowledge_search(tenant,site,actor,bot,thread,v,'fixture-model',0.8);
    if jsonb_array_length(matches) <> 1 or matches->0->>'url' <> 'https://kn-a.example/help' then
        raise exception 'Scoped retrieval or citation failed';
    end if;
    if public.knowledge_search(tenant,site,actor,bot,thread,v,'other-model',0.8) <> '[]'::jsonb
       or public.knowledge_search(tenant,site,actor,bot,thread,replace(v,'[1,','[-1,'),'fixture-model',0.8) <> '[]'::jsonb then
        raise exception 'Model and threshold filtering failed';
    end if;
    begin
        perform public.knowledge_search(tenant,site,'b4111111-1111-4111-8111-111111111111',bot,thread,v,'fixture-model',0.8);
        raise exception 'Expected other tenant lookup denial';
    exception when insufficient_privilege then null; end;
    perform public.knowledge_manage(tenant,site,actor,'delete',source,'{}');
    if exists(select 1 from public.documents where knowledge_source_id=source)
       or exists(select 1 from public.document_chunks where content='Support is available Monday.') then
        raise exception 'Deletion left documents or vectors';
    end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','a4111111-1111-4111-8111-111111111111',true);
do $$ begin
    begin
        perform * from public.document_chunks;
        raise exception 'Expected direct vector access denial';
    exception when insufficient_privilege then null; end;
    begin
        perform public.knowledge_dimensions();
        raise exception 'Expected direct worker RPC denial';
    exception when insufficient_privilege then null; end;
end $$;
rollback;
