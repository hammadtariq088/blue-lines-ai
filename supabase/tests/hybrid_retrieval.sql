-- Relevance labels and known vectors make ranking reproducible without provider calls.
begin;
do $$
declare
    actor uuid := 'a9111111-1111-4111-8111-111111111111';
    outsider uuid := 'b9111111-1111-4111-8111-111111111111';
    tenant uuid := 'a9222222-2222-4222-8222-222222222222';
    other_tenant uuid := gen_random_uuid();
    site uuid := 'a9333333-3333-4333-8333-333333333333';
    rival_site uuid := gen_random_uuid();
    foreign_site uuid := gen_random_uuid();
    bot uuid := 'a9444444-4444-8444-8444-444444444444';
    rival_bot uuid := gen_random_uuid();
    other_site_bot uuid := gen_random_uuid();
    foreign_bot uuid := gen_random_uuid();
    thread uuid := 'a9555555-5555-4555-8555-555555555555';
    source_id uuid := gen_random_uuid();
    doc_id uuid := 'a9666666-6666-4666-8666-666666666666';
    selection jsonb := jsonb_build_array(source_id);
    excluded record; excluded_source uuid; excluded_doc uuid;
    suffix text := ',' || repeat('0,',1531) || '0]';
begin
    insert into auth.users(id,email) values (actor,'hybrid-owner@example.invalid'),(outsider,'hybrid-outsider@example.invalid');
    insert into public.organizations(id,name) values(tenant,'Hybrid fixture'),(other_tenant,'Foreign hybrid fixture');
    insert into public.organization_members(organization_id,user_id,role)
    values (tenant,actor,'organization_owner'),(other_tenant,outsider,'organization_owner');
    insert into public.websites(id,organization_id,name,url)
    values (site,tenant,'Blue Lines Tech','https://hybrid.example'),(rival_site,tenant,'Other site','https://rival.example'),
        (foreign_site,other_tenant,'Foreign site','https://hybrid.example');
    insert into public.chatbots(id,organization_id,website_id,name)
    values(bot,tenant,site,'Fixture bot'),(rival_bot,tenant,site,'Rival bot'),
        (other_site_bot,tenant,rival_site,'Other site bot'),(foreign_bot,other_tenant,foreign_site,'Foreign bot');
    insert into public.conversations(id,organization_id,chatbot_id,internal_user_id) values(thread,tenant,bot,actor);
    insert into public.knowledge_sources(id,organization_id,website_id,chatbot_id,kind,source_type,title,status,file_ready)
    values(source_id,tenant,site,bot,'upload','pdf','Services PDF','ready',true);
    insert into public.documents(id,organization_id,knowledge_source_id,title,embedding_model)
    values(doc_id,tenant,source_id,'Services PDF','fixture-model');
    insert into public.document_chunks(organization_id,document_id,content,embedding,chunk_index) values
        (tenant,doc_id,'We offer design and accessibility services, including accessibility audits.',
            ('[1,0,0,0' || suffix)::extensions.vector(1536),0),
        (tenant,doc_id,'Page speed audits cover performance and Core Web Vitals. Request a proposal for pricing.',
            ('[0,1,0,0' || suffix)::extensions.vector(1536),1),
        (tenant,doc_id,'Our support team answers Monday through Friday.',
            ('[0,0,1,0' || suffix)::extensions.vector(1536),2);

    -- These chunks would win a ranking if either branch skipped an eligibility predicate.
    for excluded in select * from (values
        ('foreign tenant',other_tenant,foreign_site,foreign_bot,'manual','ready','fixture-model'),
        ('other website',tenant,rival_site,other_site_bot,'manual','ready','fixture-model'),
        ('other chatbot',tenant,site,rival_bot,'manual','ready','fixture-model'),
        ('unselected',tenant,site,bot,'manual','ready','fixture-model'),
        ('wrong model',tenant,site,bot,'manual','ready','other-model'),
        ('not ready',tenant,site,bot,'manual','pending','fixture-model'),
        ('stale website',tenant,site,bot,'url','ready','fixture-model')
    ) as x(label,org,website,chatbot,kind,status,model) loop
        insert into public.knowledge_sources(organization_id,website_id,chatbot_id,kind,source_type,title,status,indexed_website_url)
        values(excluded.org,excluded.website,excluded.chatbot,case when excluded.kind='url' then 'url' else 'text' end,
            excluded.kind,excluded.label,excluded.status,'https://old.example') returning id into excluded_source;
        insert into public.documents(organization_id,knowledge_source_id,title,embedding_model)
        values(excluded.org,excluded_source,excluded.label,excluded.model) returning id into excluded_doc;
        insert into public.document_chunks(organization_id,document_id,content,embedding,chunk_index)
        values(excluded.org,excluded_doc,'We offer services. Page speed audits and Core Web Vitals. Chess rankings.',
            ('[0.6,0,0,0.8' || suffix)::extensions.vector(1536),0);
        if excluded.label<>'unselected' then selection := selection || jsonb_build_array(excluded_source); end if;
    end loop;
    update public.chatbots b set draft_widget='{}',draft_ai=jsonb_build_object('knowledgeSourceIds',selection)
    where b.organization_id=tenant and b.website_id=site and b.id=bot;
end;
$$;

set local role service_role;
do $$
declare
    actor uuid := 'a9111111-1111-4111-8111-111111111111';
    tenant uuid := 'a9222222-2222-4222-8222-222222222222';
    site uuid := 'a9333333-3333-4333-8333-333333333333';
    bot uuid := 'a9444444-4444-8444-8444-444444444444';
    thread uuid := 'a9555555-5555-4555-8555-555555555555';
    doc_id uuid := 'a9666666-6666-4666-8666-666666666666';
    suffix text := ',' || repeat('0,',1531) || '0]';
    result jsonb;
begin
    result := public.knowledge_hybrid_search(tenant,site,actor,bot,thread,'[0.6,0,0,0.8' || suffix,
        'What services does Blue Lines Tech offer?','fixture-model',0.72);
    if result#>'{report,eligibleDocumentCount}' is distinct from '1'::jsonb
       or result#>'{report,eligibleChunkCount}' is distinct from '3'::jsonb
       or result#>'{report,matchedPassageCount}' is distinct from '1'::jsonb
       or result#>'{report,keywordOnlyPassageCount}' is distinct from '1'::jsonb
       or result#>>'{report,candidates,0,admission}' is distinct from 'keyword'
       or (result#>>'{report,candidates,0,score}')::float8 >= 0.72
       or (result#>>'{report,candidates,0,keywordScore}')::float8 <= 0
       or (result#>>'{report,candidates,0,combinedScore}')::float8 <= 0
       or result#>'{report,comparison,2,matchedPassageCount}' is distinct from '0'::jsonb
       or result#>>'{passages,0,documentId}' is distinct from doc_id::text
       or result#>>'{passages,0,text}' not like '%accessibility services%' then
        raise exception 'General services question should match the approved PDF by keyword at the unchanged semantic cutoff';
    end if;

    result := public.knowledge_hybrid_search(tenant,site,actor,bot,thread,'[0.8,0,0,0.6' || suffix,
        'What kind of work can you take on?','fixture-model',0.72);
    if result#>>'{report,candidates,0,admission}' is distinct from 'semantic'
       or result#>>'{passages,0,text}' not like '%accessibility services%' then
        raise exception 'The paraphrase should match the services passage semantically';
    end if;

    result := public.knowledge_hybrid_search(tenant,site,actor,bot,thread,'[0,0,0,1' || suffix,
        'Core Web Vitals?','fixture-model',0.72);
    if result#>>'{report,candidates,0,admission}' is distinct from 'keyword'
       or result#>>'{passages,0,text}' not like '%Core Web Vitals%' then
        raise exception 'Distinctive exact keywords should match the performance passage';
    end if;

    result := public.knowledge_hybrid_search(tenant,site,actor,bot,thread,'[0.8,0.6,0,0' || suffix,
        'Tell me about page speed audits','fixture-model',0.55);
    if result#>>'{report,candidates,0,admission}' is distinct from 'both'
       or result#>>'{passages,0,text}' not like '%Page speed audits%'
       or result#>>'{passages,1,text}' not like '%accessibility services%'
       or result#>>'{passages,1,documentId}' is distinct from doc_id::text then
        raise exception 'Fusion should promote the keyword-and-semantic passage and retain the second PDF reference';
    end if;

    result := public.knowledge_hybrid_search(tenant,site,actor,bot,thread,'[0.3,0,0,0.9539392' || suffix,
        'Does Blue Lines Tech offer chess lessons?','fixture-model',0.35);
    if result#>>'{report,reason}' is distinct from 'below_threshold' or result->'passages' is distinct from '[]'::jsonb
       or result#>'{report,threshold}' is distinct from '0.35'::jsonb then
        raise exception 'Business name and one incidental keyword should not admit an unrelated question';
    end if;

    result := public.knowledge_hybrid_search(tenant,site,actor,bot,thread,'[0,0,0,1' || suffix,
        'How much does it cost?','fixture-model',0.72);
    if result->'passages' is distinct from '[]'::jsonb then raise exception 'Expected bare follow-up miss'; end if;
    result := public.knowledge_hybrid_search(tenant,site,actor,bot,thread,'[0,0.8,0,0.6' || suffix,
        'How much does it cost?','fixture-model',0.72);
    if result#>>'{passages,0,text}' not like '%Request a proposal for pricing%'
       or result#>>'{report,candidates,0,admission}' is distinct from 'semantic' then
        raise exception 'Expected the contextualized embedding to recover the pricing guidance';
    end if;

    begin
        perform public.knowledge_hybrid_search(tenant,site,'b9111111-1111-4111-8111-111111111111',bot,thread,
            '[0,0,0,1' || suffix,'Core Web Vitals?','fixture-model',0.72);
        raise exception 'Cross-tenant hybrid search was accepted';
    exception when insufficient_privilege then null; end;
    if has_function_privilege('authenticated','public.knowledge_hybrid_search(uuid,uuid,uuid,uuid,uuid,text,text,text,double precision)','EXECUTE')
       or has_function_privilege('anon','public.widget_hybrid_search(uuid,uuid,uuid,uuid,text,boolean,text,text,text,double precision)','EXECUTE') then
        raise exception 'Scored retrieval must be server-only';
    end if;
end;
$$;
rollback;
