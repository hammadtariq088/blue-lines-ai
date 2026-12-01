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
    summary jsonb; rejection text; held bigint; unknown_hold bigint;
begin
    bot := (public.chat_test_manage(tenant,site,actor,'create_bot',null,null,
        '{"name":"Quota test","dailyTokens":100000,"requestsPerMinute":10,"instructions":"","contact":""}')->>'id')::uuid;
    thread := (public.chat_test_manage(tenant,site,actor,'create_thread',bot,null,'{}')->>'id')::uuid;
    rival_thread := (public.chat_test_manage(tenant,site,actor,'create_thread',bot,null,'{}')->>'id')::uuid;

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
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    if (summary#>>'{chatbot,accounted}')::bigint is distinct from 120::bigint
       or (summary#>>'{chatbot,actual}')::bigint is distinct from 120::bigint
       or (summary#>>'{chatbot,estimatedUsd}')::numeric is distinct from 0.012
       or summary->'project' is distinct from 'null'::jsonb then
        raise exception 'PDF usage must replace its estimate without exposing other tenants';
    end if;
    summary := public.chat_test_usage(tenant,site,platform,bot,100000);
    if (summary#>>'{project,accounted}')::bigint < 129
       or (summary#>>'{project,pending}')::bigint < 9 then raise exception 'Expected pending carryover'; end if;

    turn := (public.chat_test_begin(tenant,site,actor,bot,thread,'hello',1024,100000,1)->>'turn')::uuid;
    perform public.chat_test_reserve_context(tenant,site,actor,bot,thread,turn,400,100000);
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    held := (summary#>>'{chatbot,pending}')::bigint;
    if held is null or held <= 3479 or (summary#>>'{chatbot,accounted}')::bigint <> held+120 then
        raise exception 'Active chat and context holds must count in full';
    end if;
    begin
        perform public.chat_test_begin(tenant,site,actor,bot,rival_thread,'hello',1024,held::integer,1);
        raise exception 'Expected the first active hold to block the competing conversation';
    exception when program_limit_exceeded then
        get stacked diagnostics rejection = pg_exception_detail;
        if sqlerrm <> 'chat_test_project_budget_exhausted'
           or rejection::jsonb->'project' is distinct from 'null'::jsonb
           or (rejection::jsonb->>'requestedTokens')::integer <= 3079 then raise; end if;
    end;
    perform public.chat_test_finish(tenant,site,actor,bot,thread,turn,'completed','Hello',
        '{"inputTokens":35,"outputTokens":5,"estimatedUsd":0.002,"singleAttempt":true}');
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    if (summary#>>'{chatbot,accounted}')::bigint is distinct from 160::bigint
       or (summary#>>'{chatbot,pending}')::bigint is distinct from 0::bigint then
        raise exception 'Chat provider usage must settle the entire context without a second charge';
    end if;
    begin
        perform public.chat_test_finish(tenant,site,actor,bot,thread,turn,'completed','Hello',
            '{"inputTokens":35,"outputTokens":5,"singleAttempt":true}');
        raise exception 'Expected duplicate finalization denial';
    exception when no_data_found then null; end;
    unknown_turn := (public.chat_test_begin(tenant,site,actor,bot,rival_thread,'hello',1024,100000,1)->>'turn')::uuid;
    perform public.chat_test_reserve_context(tenant,site,actor,bot,rival_thread,unknown_turn,300,100000);
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    unknown_hold := (summary#>>'{chatbot,pending}')::bigint;
    perform public.chat_test_finish(tenant,site,actor,bot,rival_thread,unknown_turn,'timeout',null,'{"singleAttempt":true}');
    summary := public.chat_test_usage(tenant,site,actor,bot,100000);
    if unknown_hold is null or unknown_hold <= 300
       or (summary#>>'{chatbot,finalized}')::bigint is distinct from 160+unknown_hold
       or (summary#>>'{chatbot,actual}')::bigint is distinct from 160::bigint then
        raise exception 'Unknown chat and context usage must retain their estimate';
    end if;
    begin
        perform public.chat_test_usage(tenant,site,'b7111111-1111-4111-8111-111111111111',bot,100000);
        raise exception 'Expected cross-tenant usage denial';
    exception when insufficient_privilege then null; end;
end;
$$;

set local role authenticated;
do $$ begin
    begin
        perform public.chat_test_usage(null,null,null,null,100000);
        raise exception 'Expected direct browser RPC denial';
    exception when insufficient_privilege then null; end;
end $$;
rollback;
