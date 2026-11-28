-- Run only against the disposable, migrated database as postgres.
begin;
insert into auth.users(id,email) values
 ('a3111111-1111-4111-8111-111111111111','private-test-a@example.invalid'),
 ('b3111111-1111-4111-8111-111111111111','private-test-b@example.invalid');
insert into public.organizations(id,name) values
 ('a3222222-2222-4222-8222-222222222222','Private test A'),
 ('b3222222-2222-4222-8222-222222222222','Private test B');
insert into public.organization_members(organization_id,user_id,role) values
 ('a3222222-2222-4222-8222-222222222222','a3111111-1111-4111-8111-111111111111','organization_owner'),
 ('a3222222-2222-4222-8222-222222222222','b3111111-1111-4111-8111-111111111111','organization_admin'),
 ('b3222222-2222-4222-8222-222222222222','b3111111-1111-4111-8111-111111111111','organization_owner');
insert into public.websites(id,organization_id,name,url) values
 ('a3333333-3333-4333-8333-333333333333','a3222222-2222-4222-8222-222222222222','Private site A','https://a.example'),
 ('b3333333-3333-4333-8333-333333333333','b3222222-2222-4222-8222-222222222222','Private site B','https://b.example');

set local role service_role;
do $$
declare
  tenant uuid := 'a3222222-2222-4222-8222-222222222222';
  site uuid := 'a3333333-3333-4333-8333-333333333333';
  actor uuid := 'a3111111-1111-4111-8111-111111111111';
  chatbot uuid; thread uuid; turn uuid;
begin
  chatbot := (public.chat_test_manage(tenant, site, actor, 'create_bot', null, null,
    '{"name":"Private tester","dailyTokens":100000,"requestsPerMinute":1,"instructions":"Test memo","contact":""}'::jsonb)->>'id')::uuid;
  thread := (public.chat_test_manage(tenant, site, actor, 'create_thread', chatbot, null, '{}'::jsonb)->>'id')::uuid;
  begin
    perform public.chat_test_begin(tenant, site, actor, chatbot, thread, 'Test', 100, 1);
    raise exception 'Expected project budget denial';
  exception when program_limit_exceeded then null; end;
  turn := (public.chat_test_begin(tenant, site, actor, chatbot, thread, 'Hello', 100, 100000)->>'turn')::uuid;
  begin
    perform public.chat_test_begin(tenant, site, actor, chatbot, thread, 'Duplicate', 100, 100000);
    raise exception 'Expected concurrent request denial';
  exception when lock_not_available then null; end;
  perform public.chat_test_finish(tenant, site, actor, chatbot, thread, turn, 'completed', 'Hello back',
    '{"inputTokens":10,"outputTokens":2,"model":"test","estimatedUsd":0.0001}'::jsonb);
  begin
    perform public.chat_test_begin(tenant, site, actor, chatbot, thread, 'Too many', 100, 100000);
    raise exception 'Expected chatbot rate denial';
  exception when program_limit_exceeded then null; end;
  begin
    perform public.chat_test_begin(tenant, 'b3333333-3333-4333-8333-333333333333', actor, chatbot, thread, 'Wrong site', 100, 100000);
    raise exception 'Expected website-scope denial';
  exception when insufficient_privilege then null; end;
  perform set_config('test.chat_thread',thread::text,true);
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','a3111111-1111-4111-8111-111111111111',true);
do $$ begin
  if (select count(*) from public.messages where conversation_id=current_setting('test.chat_thread')::uuid) <> 2 then
    raise exception 'Expected persisted user and assistant messages';
  end if;
  if not exists(select 1 from public.usage_logs where organization_id='a3222222-2222-4222-8222-222222222222'
      and event_type='internal_chat' and quantity=12) then raise exception 'Expected persisted usage'; end if;
  begin
    perform configuration from public.chatbots;
    raise exception 'Expected configuration column denial';
  exception when insufficient_privilege then null; end;
  begin
    perform public.chat_test_manage(null,null,null,'create_bot',null,null,'{}'::jsonb);
    raise exception 'Expected service-only RPC denial';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','b3111111-1111-4111-8111-111111111111',true);
do $$ begin
  if exists(select 1 from public.conversations where id=current_setting('test.chat_thread')::uuid)
     or exists(select 1 from public.messages where conversation_id=current_setting('test.chat_thread')::uuid) then
    raise exception 'Another administrator can read the private transcript';
  end if;
end $$;
rollback;
