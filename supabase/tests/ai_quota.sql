-- Run as postgres on a disposable migrated database. All fixture writes roll back.
begin;
insert into auth.users(id,email) values
 ('a7111111-1111-4111-8111-111111111111','quota-owner@example.invalid'),
 ('b7111111-1111-4111-8111-111111111111','quota-other@example.invalid'),
 ('c7111111-1111-4111-8111-111111111111','quota-platform@example.invalid');
update public.profiles set platform_role='platform_admin' where id='c7111111-1111-4111-8111-111111111111';
insert into public.organizations(id,name) values ('a7222222-2222-4222-8222-222222222222','Quota fixture A'),
 ('b7222222-2222-4222-8222-222222222222','Quota fixture B');
insert into public.organization_members(organization_id,user_id,role) values
 ('a7222222-2222-4222-8222-222222222222','a7111111-1111-4111-8111-111111111111','organization_owner'),
 ('b7222222-2222-4222-8222-222222222222','b7111111-1111-4111-8111-111111111111','organization_owner'),
 ('a7222222-2222-4222-8222-222222222222','c7111111-1111-4111-8111-111111111111','organization_admin');
insert into public.websites(id,organization_id,name,url) values
 ('a7333333-3333-4333-8333-333333333333','a7222222-2222-4222-8222-222222222222','Quota fixture site','https://q-a.example');

-- Confirm an unresolved reservation from before midnight still counts.
insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,status,reserved_tokens,created_at)
values ('b7222222-2222-4222-8222-222222222222','b7444444-4444-4444-8444-444444444444',
 'b7555555-5555-4555-8555-555555555555','pending',9,date_trunc('day',now(),'UTC')-interval '1 hour');

do $$
declare
    invalid record;
    violated text;
    existing_turn uuid := (select id from private.chat_test_turns where chatbot_id='b7444444-4444-4444-8444-444444444444');
begin
    for invalid in select * from (values
        ('pending',   0::bigint, 10, 'chat',      null::numeric, null::uuid, 'chat_test_turns_actual_tokens_settlement_check'),
        ('pending',   1,         10, 'embedding', null,         null,       'chat_test_turns_actual_tokens_settlement_check'),
        ('completed', -1,        10, 'chat',      null,         null,       'chat_test_turns_actual_tokens_settlement_check'),
        ('pending',   null,      0,  'embedding', null,         null,       'chat_test_turns_reserved_tokens_check'),
        ('pending',   null,      -1, 'context',   null,         null,       'chat_test_turns_reserved_tokens_check'),
        ('invalid',   null,      10, 'chat',      null,         null,       'chat_test_turns_status_check'),
        ('pending',   null,      10, 'invalid',   null,         null,       'chat_test_turns_operation_check'),
        ('completed', 0,         10, 'chat',      -0.01,        null,       'chat_test_turns_estimated_usd_check'),
        ('pending',   null,      10, 'chat',      null,         existing_turn, null)
    ) as bad(status,actual,held,operation,cost,parent,expected) loop
        begin
            insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,status,
                actual_tokens,reserved_tokens,operation,estimated_usd,parent_turn_id)
            values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),invalid.status,
                invalid.actual,invalid.held,invalid.operation,invalid.cost,invalid.parent);
            raise exception 'Invalid quota ledger row was accepted';
        exception when check_violation then
            get stacked diagnostics violated = constraint_name;
            if invalid.expected is not null and violated is distinct from invalid.expected then raise; end if;
        end;
    end loop;
end;
$$;

set local role service_role;
do $$
declare
    tenant uuid := 'a7222222-2222-4222-8222-222222222222';
    site uuid := 'a7333333-3333-4333-8333-333333333333';
    actor uuid := 'a7111111-1111-4111-8111-111111111111';
    platform uuid := 'c7111111-1111-4111-8111-111111111111';
    source uuid := 'a7666666-6666-4666-8666-666666666666';
    bot uuid; thread uuid; rival_thread uuid; turn uuid; unknown_turn uuid; mark uuid; job uuid;
    run uuid := gen_random_uuid(); vector text := '[1,' || repeat('0,',1534) || '0]';
    summary jsonb; reservation jsonb; retrieval jsonb; rejection text; expected_hold integer; held bigint; unknown_hold bigint;
begin
    bot := (public.chat_test_manage(tenant,site,actor,'create_bot',null,null,
        '{"name":"Quota test","dailyTokens":6000,"requestsPerMinute":10,"instructions":"","contact":""}')->>'id')::uuid;
    thread := (public.chat_test_manage(tenant,site,actor,'create_thread',bot,null,'{}')->>'id')::uuid;
    rival_thread := (public.chat_test_manage(tenant,site,actor,'create_thread',bot,null,'{}')->>'id')::uuid;
    perform set_config('quota.test_bot',bot::text,true);

    -- Simulate completed PDF extraction and a provider-reported embedding charge.
    perform public.knowledge_manage(tenant,site,actor,'create',source,jsonb_build_object('bot',bot,'type','pdf','title','Support PDF'));
    perform public.knowledge_manage(tenant,site,actor,'uploaded',source,'{}');
    job := (public.knowledge_manage(tenant,site,actor,'queue',source,'{}')->>'jobId')::uuid;
    perform public.knowledge_work(job,run,'claim','{}');
    for batch in 1..3 loop
        mark := public.knowledge_reserve(tenant,site,actor,bot,null,job,run,33000 + case when batch=3 then 500 else 0 end,100000,'embedding');
        perform public.knowledge_embed_finish(mark,'{"inputTokens":40,"estimatedUsd":0.004,"singleAttempt":true}');
    end loop;
    perform public.knowledge_work(job,run,'commit',jsonb_build_object('model','fixture-model','documents',jsonb_build_array(
        jsonb_build_object('title','Support PDF','hash','quota-pdf','signature','quota-pdf',
         'chunks',jsonb_build_array(jsonb_build_object('text','Call support Monday','index',0,'vector',vector::jsonb))))));
    if (select s.status from public.knowledge_sources s where s.id=source) is distinct from 'ready' then
        raise exception 'Expected ready PDF knowledge source';
    end if;
    retrieval := public.knowledge_search_report(tenant,site,actor,bot,thread,vector,'fixture-model',0.72);
    if retrieval#>'{report,eligibleDocumentCount}' is distinct from '1'::jsonb
       or retrieval#>'{report,eligibleChunkCount}' is distinct from '1'::jsonb
       or retrieval#>'{report,highestSimilarity}' is distinct from '1'::jsonb
       or retrieval#>'{report,matchedPassageCount}' is distinct from '1'::jsonb
       or retrieval#>>'{passages,0,title}' is distinct from 'Support PDF'
       or retrieval#>'{passages,0,url}' is distinct from 'null'::jsonb
       or retrieval#>>'{passages,0,text}' is distinct from 'Call support Monday' then
        raise exception 'Expected matching PDF passage and file citation';
    end if;
    -- Controlled vectors for a paraphrase of the supported question and a distractor.
    retrieval := public.knowledge_search_report(tenant,site,actor,bot,thread,
        '[0.78,0.6257795,' || repeat('0,',1533) || '0]','fixture-model',0.72);
    if retrieval#>'{report,matchedPassageCount}' is distinct from '1'::jsonb
       or retrieval#>'{report,comparison,3,matchedPassageCount}' is distinct from '0'::jsonb then
        raise exception 'Expected paraphrase to pass 0.72 and fail 0.8';
    end if;
    retrieval := public.knowledge_search_report(tenant,site,actor,bot,thread,
        '[0.6,0.8,' || repeat('0,',1533) || '0]','fixture-model',0.72);
    if retrieval#>>'{report,reason}' is distinct from 'below_threshold'
       or abs((retrieval#>>'{report,highestSimilarity}')::double precision-0.6)>0.00001
       or retrieval->'passages' is distinct from '[]'::jsonb
       or retrieval#>'{report,comparison,0,matchedPassageCount}' is distinct from '1'::jsonb
       or retrieval#>'{report,comparison,1,matchedPassageCount}' is distinct from '0'::jsonb then
        raise exception 'Expected distractor to fail 0.72 and pass the 0.55 comparison';
    end if;
    retrieval := public.knowledge_search_report(tenant,site,actor,bot,thread,null,'mismatched-model',0.72);
    if retrieval#>>'{report,reason}' is distinct from 'embedding_model_mismatch'
       or retrieval#>'{report,eligibleChunkCount}' is distinct from '0'::jsonb then
        raise exception 'Expected model mismatch to prevent embedding preflight';
    end if;
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    if (summary#>>'{knowledge,accounted}')::bigint is distinct from 120::bigint
       or (summary#>>'{knowledge,actual}')::bigint is distinct from 120::bigint
       or (summary#>>'{knowledge,estimatedUsd}')::numeric is distinct from 0.012
       or summary ? 'project' or (summary#>>'{chatbot,accounted}')::bigint<>0 then
        raise exception 'PDF usage must replace its estimate without exposing other tenants';
    end if;
    summary := public.chat_test_usage(tenant,site,platform,bot,100000);
    if summary ? 'project' or (summary#>>'{chatbot,pending}')::bigint<>0 then
        raise exception 'Expected tenant scoped balances';
    end if;

    reservation := public.chat_test_begin(tenant,site,actor,bot,thread,'hello',1024,100000,1);
    turn := (reservation->>'turn')::uuid;
    expected_hold := 3079 + octet_length((reservation->'settings')::text) + octet_length(reservation->>'business');
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    if turn is null or reservation->'history' is distinct from '[]'::jsonb
       or (summary#>>'{chatbot,pending}')::bigint is distinct from expected_hold::bigint then
        raise exception 'A new chat hold must reserve exactly one attempt without any actual usage';
    end if;
    mark := public.knowledge_reserve(tenant,site,actor,bot,thread,null,null,37,100000,'embedding');
    begin
        perform public.knowledge_embed_finish(gen_random_uuid(),bot,mark,'{"inputTokens":1,"singleAttempt":true}');
        raise exception 'Unexpected cross-tenant embedding settlement';
    exception when no_data_found then null; end;
    perform public.knowledge_embed_finish(tenant,bot,mark,'{"inputTokens":1,"singleAttempt":true}');
    perform public.chat_test_reserve_context(tenant,site,actor,bot,thread,turn,400,100000);
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    held := (summary#>>'{chatbot,pending}')::bigint;
    if held is distinct from (expected_hold+400)::bigint
       or (summary#>>'{chatbot,accounted}')::bigint is distinct from held+1 then
        raise exception 'Active chat and context holds must count in full';
    end if;
    begin
        perform public.chat_test_begin(tenant,site,actor,bot,rival_thread,'hello',1024,1,1);
        raise exception 'Expected the first active hold to block the competing conversation';
    exception when program_limit_exceeded then
        get stacked diagnostics rejection = pg_exception_detail;
        if sqlerrm <> 'ai_chat_daily_tokens'
           or rejection::jsonb ? 'project' or rejection::jsonb->>'retryAt' is null
           or (rejection::jsonb->>'requestedTokens')::integer <= 3079 then raise; end if;
    end;
    perform public.chat_test_finish(tenant,site,actor,bot,thread,turn,'completed','Hello',
        '{"inputTokens":35,"outputTokens":5,"estimatedUsd":0.002,"singleAttempt":true}');
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    if (summary#>>'{chatbot,accounted}')::bigint is distinct from 41::bigint
       or (summary#>>'{chatbot,pending}')::bigint is distinct from 0::bigint then
        raise exception 'Chat provider usage must settle the entire context without a second charge';
    end if;
    begin
        perform public.chat_test_finish(tenant,site,actor,bot,thread,turn,'completed','Hello',
            '{"inputTokens":35,"outputTokens":5,"singleAttempt":true}');
        raise exception 'Expected duplicate finalization denial';
    exception when no_data_found then null; end;
    turn := (public.chat_test_begin(tenant,site,actor,bot,thread,'Hi',1024,100000,1)->>'turn')::uuid;
    perform public.chat_test_finish(tenant,site,actor,bot,thread,turn,'completed','Hello! How can I help you?',
        '{"inputTokens":0,"outputTokens":0,"estimatedUsd":0,"singleAttempt":true}');
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    if (summary#>>'{chatbot,actual}')::bigint is distinct from 41::bigint
       or (summary#>>'{chatbot,accounted}')::bigint is distinct from 41::bigint
       or (summary#>>'{chatbot,pending}')::bigint is distinct from 0::bigint
       or not exists(select 1 from public.messages m where m.organization_id=tenant and m.conversation_id=thread
           and m.role='assistant' and m.content='Hello! How can I help you?' and m.citations='[]'::jsonb) then
        raise exception 'Deterministic greeting must save an assistant message and release the hold at zero usage';
    end if;
    unknown_turn := (public.chat_test_begin(tenant,site,actor,bot,rival_thread,'hello',1024,100000,1)->>'turn')::uuid;
    perform public.chat_test_reserve_context(tenant,site,actor,bot,rival_thread,unknown_turn,300,100000);
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    unknown_hold := (summary#>>'{chatbot,pending}')::bigint;
    perform public.chat_test_finish(tenant,site,actor,bot,rival_thread,unknown_turn,'timeout',null,'{"singleAttempt":true}');
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    if unknown_hold is null or unknown_hold <= 300
       or (summary#>>'{chatbot,finalized}')::bigint is distinct from 41+unknown_hold
       or (summary#>>'{chatbot,actual}')::bigint is distinct from 41::bigint then
        raise exception 'Unknown chat and context usage must retain their estimate';
    end if;
    if (summary#>>'{chatbot,unknown}')::bigint<>unknown_hold or (summary->>'accountedUsd')::numeric<=0.012 then
        raise exception 'Unknown exposure missing from monthly spending';
    end if;
    begin
        perform public.chat_test_usage(tenant,site,'b7111111-1111-4111-8111-111111111111',bot,100000);
        raise exception 'Expected cross-tenant usage denial';
    exception when insufficient_privilege then null; end;
end;
$$;

reset role;
do $$
declare
    tenant uuid := 'a7222222-2222-4222-8222-222222222222';
    bot uuid := current_setting('quota.test_bot')::uuid;
    mark uuid; before_stale numeric;
begin
    select id into mark from private.chat_test_turns where organization_id=tenant and chatbot_id=bot and status='timeout' and operation='chat';
    begin
        perform private.ai_reconcile(gen_random_uuid(),bot,mark,'{"inputTokens":10,"outputTokens":2}','wrong-tenant');
        raise exception 'Cross-tenant reconciliation succeeded';
    exception when no_data_found then null; end;
    perform private.ai_reconcile(tenant,bot,mark,'{"inputTokens":10,"outputTokens":2}','verified-fixture');
    if not exists(select 1 from private.chat_test_turns where id=mark and actual_tokens=12 and estimated_usd=0.000014)
       or not exists(select 1 from private.chat_test_turns where parent_turn_id=mark and actual_tokens=0) then
        raise exception 'Reconciliation failed to settle linked context';
    end if;
    begin
        perform private.ai_reconcile(tenant,bot,mark,'{"inputTokens":0,"outputTokens":0}','duplicate');
        raise exception 'Duplicate correction succeeded';
    exception when no_data_found then null; end;
    update private.chat_test_turns set created_at=clock_timestamp()-interval '2 days'
        where organization_id='b7222222-2222-4222-8222-222222222222' and status='pending';
    select sum(charged_usd) into before_stale from private.ai_charges;
    if private.ai_mark_stale()<>1 or private.ai_mark_stale()<>0 then raise exception 'Stale sweep failed'; end if;
    if (select sum(charged_usd) from private.ai_charges)<>before_stale then
        raise exception 'Stale sweep released a potential charge';
    end if;
    if has_function_privilege('authenticated','private.ai_mark_stale()','EXECUTE') or
        has_function_privilege('service_role','private.ai_reconcile(uuid,uuid,uuid,jsonb,text)','EXECUTE') then
        raise exception 'Unexpected reconciliation grants';
    end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','a7111111-1111-4111-8111-111111111111',true);
do $$
declare
    tenant uuid := 'a7222222-2222-4222-8222-222222222222';
    site uuid := 'a7333333-3333-4333-8333-333333333333';
    bot uuid := current_setting('quota.test_bot')::uuid;
    inventory jsonb;
begin
    begin
        perform public.chat_test_usage(null,null,null,null,100000);
        raise exception 'Expected direct browser RPC denial';
    exception when insufficient_privilege then null; end;
    inventory := public.knowledge_retrieval_status(tenant,site,bot,'fixture-model',0.72);
    if inventory->>'selectionMode' is distinct from 'legacy' or inventory ? 'passages'
       or inventory#>>'{sources,0,type}' is distinct from 'pdf'
       or inventory#>'{sources,0,embeddingCount}' is distinct from '1'::jsonb
       or inventory#>'{sources,0,suspectTextChunkCount}' is distinct from '0'::jsonb
       or inventory->'vectorDimensions' is distinct from '1536'::jsonb
       or inventory::text like '%Call support Monday%' then
        raise exception 'PDF inventory must show index health without exposing a passage';
    end if;
    if has_function_privilege('authenticated','public.knowledge_search_report(uuid,uuid,uuid,uuid,uuid,text,text,double precision)','EXECUTE')
       or has_function_privilege('anon','public.knowledge_retrieval_status(uuid,uuid,uuid,text,double precision)','EXECUTE') then
        raise exception 'Unexpected retrieval RPC grants';
    end if;
    perform set_config('request.jwt.claim.sub','b7111111-1111-4111-8111-111111111111',true);
    begin
        perform public.knowledge_retrieval_status(tenant,site,bot,'fixture-model',0.72);
        raise exception 'Expected cross-tenant inventory denial';
    exception when insufficient_privilege then null; end;
end $$;
rollback;
