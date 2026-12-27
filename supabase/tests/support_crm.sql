begin;
insert into auth.users(id,email) values
 ('88111111-1111-4111-8111-111111111111','support-owner@example.invalid'),
 ('88111111-1111-4111-8111-111111111112','support-agent@example.invalid'),
 ('88111111-1111-4111-8111-111111111113','support-outsider@example.invalid');
insert into public.organizations(id,name) values
 ('88222222-2222-4222-8222-222222222221','Support fixture'),
 ('88222222-2222-4222-8222-222222222222','Different tenant');
insert into public.organization_members(organization_id,user_id,role) values
 ('88222222-2222-4222-8222-222222222221','88111111-1111-4111-8111-111111111111','organization_owner'),
 ('88222222-2222-4222-8222-222222222221','88111111-1111-4111-8111-111111111112','support_agent'),
 ('88222222-2222-4222-8222-222222222222','88111111-1111-4111-8111-111111111113','organization_owner');
insert into public.websites(id,organization_id,name,url) values
 ('88333333-3333-4333-8333-333333333331','88222222-2222-4222-8222-222222222221','Support site','https://support.example.invalid'),
 ('88333333-3333-4333-8333-333333333332','88222222-2222-4222-8222-222222222221','Separate site','https://separate.example.invalid');
insert into public.chatbots(id,widget_public_id,organization_id,website_id,name,status,published_widget,published_ai,published_at)
values ('88444444-4444-4444-8444-444444444441','88444444-4444-4444-8444-444444444442',
    '88222222-2222-4222-8222-222222222221','88333333-3333-4333-8333-333333333331','Support bot','active',
    '{"name":"Support bot","domains":["support.example.invalid"],"language":"en","email":"","whatsapp":"","supportMessage":""}',
    '{"personality":"professional","instructions":"Fixture","dailyTokens":5000,"requestsPerMinute":10,
      "knowledgeDailyTokens":42000,"catalogDailyTokens":21000,"monthlyUsd":12.5,"knowledgeSourceIds":[]}',now());
insert into public.conversations(id,organization_id,chatbot_id,internal_user_id)
values ('88555555-5555-4555-8555-555555555551','88222222-2222-4222-8222-222222222221',
    '88444444-4444-4444-8444-444444444441','88111111-1111-4111-8111-111111111111');
insert into public.messages(organization_id,conversation_id,role,content)
values ('88222222-2222-4222-8222-222222222221','88555555-5555-4555-8555-555555555551','user','Private test fixture');

do $$
declare
    tenant constant uuid := '88222222-2222-4222-8222-222222222221';
    owner_id constant uuid := '88111111-1111-4111-8111-111111111111';
    agent constant uuid := '88111111-1111-4111-8111-111111111112';
    outsider constant uuid := '88111111-1111-4111-8111-111111111113';
    site constant uuid := '88333333-3333-4333-8333-333333333331';
    other_site constant uuid := '88333333-3333-4333-8333-333333333332';
    test_id constant uuid := '88555555-5555-4555-8555-555555555551';
    bot constant uuid := '88444444-4444-4444-8444-444444444441';
    public_id constant uuid := '88444444-4444-4444-8444-444444444442';
    origin constant text := 'https://support.example.invalid'; fingerprint constant text := repeat('d',64);
    sid uuid; turn jsonb; raw jsonb; lead uuid; msg uuid;
    today text := (clock_timestamp() at time zone 'UTC')::date::text;
    dates jsonb := jsonb_build_object('from',today,'to',today);
    request jsonb := '{"message":"First public message","outputLimit":512,"projectLimit":1000000}';
    verified jsonb := '{"inputTokens":8,"outputTokens":4,"singleAttempt":true,"estimatedUsd":0.000002}';
    consent jsonb := '{"fields":{"email":"fixture@example.invalid","fullName":"Fixture Visitor"},"requestId":"88666666-6666-4666-8666-666666666661","consent":true}';
    delivery jsonb := '{"action":"message","requestId":"88777777-7777-4777-8777-777777777771","message":"Human reply"}';
begin
    set local role anon;
    if has_function_privilege('anon','public.support_inbox(uuid,jsonb)','execute')
        or has_function_privilege('authenticated','public.support_widget(uuid,uuid,uuid,uuid,text,boolean,text,jsonb)','execute')
        or has_table_privilege('authenticated','public.support_activity','select') then
        raise exception 'Over-broad support grants';
    end if;
    set local role authenticated;
    perform set_config('request.jwt.claim.sub',owner_id::text,true);
    perform public.support_configuration(tenant,bot,'{"enabled":true,"gradual":true,"disclosure":"We use your details for follow-up.",
        "fields":[{"key":"email","label":"Work email","required":true},{"key":"fullName","label":"Name","required":false}]}');
    if jsonb_array_length(public.support_inbox(tenant,'{"channel":"test"}'))<>1 then raise exception 'Owner cannot view own test'; end if;
    perform set_config('request.jwt.claim.sub','',true);

    set local role service_role;
    sid := (public.widget_open(public_id,origin,'support.example.invalid',fingerprint,true)->>'session')::uuid;
    perform public.support_widget(sid,tenant,site,bot,origin,true,'enable_resume');
    if public.support_widget(sid,tenant,site,bot,origin,true,'resume')->>'publicId' is distinct from public_id::text then
        raise exception 'Renewal failed';
    end if;
    begin
        perform public.support_widget(sid,tenant,site,bot,'https://outside.example.invalid',true,'history');
        raise exception 'Origin replay accepted';
    exception when no_data_found then null; end;
    begin
        perform public.support_widget(test_id,tenant,site,bot,origin,true,'history');
        raise exception 'Private test reached widget';
    exception when no_data_found then null; end;
    begin
        perform public.support_widget(sid,tenant,other_site,bot,origin,true,'history');
        raise exception 'Separate site reached widget';
    exception when no_data_found then null; end;
    request := request||jsonb_build_object('fingerprint',fingerprint);
    turn := public.widget_submit(sid,tenant,site,bot,origin,true,true,public_id,fingerprint,request->>'message',512);
    if public.widget_submit(sid,tenant,site,bot,origin,true,true,public_id,fingerprint,request->>'message',512)
        is distinct from '{"duplicate":true}'::jsonb then raise exception 'Duplicate support delivery'; end if;
    if not (turn ? 'turn') or jsonb_typeof(turn->'revision') is distinct from 'number'
       or not (turn->'settings' @> '{"knowledgeDailyTokens":42000,"catalogDailyTokens":21000,"monthlyUsd":12.5}')
       or turn->'settings' ? 'knowledgeSourceIds' then
        raise exception 'Support reservation projection failed';
    end if;
    raw := public.support_widget(
        (public.widget_open(public_id,origin,'support.example.invalid',fingerprint,true)->>'session')::uuid,
        tenant,site,bot,origin,true,'begin',request);
    if raw->'limit' is distinct from 'true'::jsonb or raw->>'reason' is distinct from 'ai_chat_daily_tokens'
       or (raw->>'detail')::jsonb->>'retryAt' is null or raw ? 'turn' then
        raise exception 'Expected support quota denial with retry details';
    end if;

    set local role authenticated;
    perform set_config('request.jwt.claim.sub',agent::text,true);
    if jsonb_array_length(public.support_inbox(tenant,'{"channel":"test"}'))<>0 then raise exception 'Agent saw private test'; end if;
    begin
        perform public.support_notifications(tenant,'{"action":"preference","kind":"usage_limit","enabled":true}');
        raise exception 'Agent changed an owner notification preference';
    exception when insufficient_privilege then null; end;
    if jsonb_array_length(public.support_inbox(tenant,'{"unread":"true"}'))<>1 then raise exception 'Unread customer conversation missing'; end if;
    begin
        perform public.support_conversation(tenant,sid,'write',jsonb_build_object('action','assign','agent',outsider));
        raise exception 'Cross-tenant assignee accepted';
    exception when insufficient_privilege then null; end;
    perform public.support_conversation(tenant,sid,'write','{"action":"takeover"}');
    perform public.support_conversation(tenant,sid,'write',delivery);
    perform public.support_conversation(tenant,sid,'write',delivery);
    select id into msg from public.messages where organization_id=tenant and conversation_id=sid and role='agent';
    perform public.support_conversation(tenant,sid,'write',jsonb_build_object('action','read','upTo',msg));
    if public.support_inbox(tenant,'{"unread":"true"}')<>'[]'::jsonb then raise exception 'Read did not clear unread'; end if;
    begin
        perform public.support_leads(tenant,'{}',true);
        raise exception 'Agent exported customer data';
    exception when insufficient_privilege then null; end;
    begin
        perform public.support_conversation(tenant,sid,'export');
        raise exception 'Agent exported conversation';
    exception when insufficient_privilege then null; end;
    perform set_config('request.jwt.claim.sub','',true);

    set local role service_role;
    if public.support_widget(sid,tenant,site,bot,origin,true,'guard',turn)->>'active'<>'false' then
        raise exception 'In-flight AI fence missed takeover';
    end if;
    raw := public.support_widget(sid,tenant,site,bot,origin,true,'finish',turn||jsonb_build_object('result','completed','answer','Stale answer','usage',verified));
    if raw->>'accepted'<>'false' then raise exception 'Stale reply accepted after takeover'; end if;
    raw := public.support_widget(sid,tenant,site,bot,origin,true,'begin',request);
    if raw->>'handling'<>'human' or raw ? 'turn' then raise exception 'Human mode reserved AI'; end if;
    raw := public.support_widget(sid,tenant,site,bot,origin,true,'history');
    consent := consent||jsonb_build_object('revision',raw->>'leadFormRevision');
    if jsonb_array_length(raw->'messages')<>3 or raw->'messages'->1->>'role'<>'agent' then
        raise exception 'Visitor transcript did not preserve delivery semantics';
    end if;
    begin
        perform public.support_widget(sid,tenant,site,bot,origin,true,'lead',consent-'consent');
        raise exception 'Missing consent was accepted';
    exception when invalid_parameter_value then null; end;
    begin
        perform public.support_widget(sid,tenant,site,bot,origin,true,'lead',consent||'{"fields":{"fullName":"Visitor"}}');
        raise exception 'Missing required field was accepted';
    exception when invalid_parameter_value then null; end;
    begin
        perform public.support_widget(sid,tenant,site,bot,origin,true,'lead',consent||jsonb_build_object('revision',gen_random_uuid()));
        raise exception 'Stale disclosure was accepted';
    exception when lock_not_available then null; end;
    perform public.support_widget(sid,tenant,site,bot,origin,true,'lead',consent);
    perform public.support_widget(sid,tenant,site,bot,origin,true,'lead',consent||'{"requestId":"88666666-6666-4666-8666-666666666662"}');
    if (select count(*) from public.leads l where l.organization_id=tenant and l.conversation_id=sid)<>1 then
        raise exception 'Duplicate lead persisted';
    end if;
    select id into lead from public.leads l where l.organization_id=tenant and l.conversation_id=sid;

    set local role authenticated;
    perform set_config('request.jwt.claim.sub',outsider::text,true);
    if exists(select 1 from public.leads where id=lead) then raise exception 'Cross-tenant direct lead read'; end if;
    begin
        perform public.support_notifications(tenant);
        raise exception 'Cross-tenant notifications leaked';
    exception when insufficient_privilege then null; end;
    begin
        perform public.support_inbox(tenant,'{}');
        raise exception 'Cross-tenant inbox leaked';
    exception when insufficient_privilege then null; end;
    perform set_config('request.jwt.claim.sub',owner_id::text,true);
    raw := public.support_notifications(tenant);
    if (raw->>'unread')::int<>2 or not (raw->'items' @> jsonb_build_array(jsonb_build_object('kind','usage_limit','resource_id',bot))) then
        raise exception 'Expected the original notification and one chatbot quota alert';
    end if;
    perform public.support_notifications(tenant,'{"action":"read_all"}');
    if (public.support_notifications(tenant)->>'unread')::int<>0 then raise exception 'Mark all failed'; end if;
    begin
        perform public.support_lead(tenant,lead,'write',jsonb_build_object('action','assign','agent',outsider));
        raise exception 'Cross-tenant lead assignment accepted';
    exception when insufficient_privilege then null; end;
    perform public.support_lead(tenant,lead,'write','{"action":"stage","stage":"converted"}');
    perform public.support_conversation(tenant,sid,'write','{"action":"status","status":"resolved"}');
    raw := public.support_analytics(tenant,dates);
    if (raw->'totals'->>'messages')::int<>3 or (raw->'totals'->>'conversations')::int<>1
        or (raw->'totals'->>'resolved')::int<>1 or (raw->'totals'->>'converted')::int<>1
        or (raw->'totals'->>'capture_rate')::numeric<>1 or (raw->'latency'->>'samples')::int<>1 then
        raise exception 'Business aggregate incorrect: %',raw;
    end if;
    raw := public.support_analytics(tenant,dates||jsonb_build_object('website',other_site));
    if (raw->'totals'->>'messages')::int<>0 or raw->'totals'->>'capture_rate' is not null then
        raise exception 'Empty scoped analytics incorrect';
    end if;
    raw := public.support_usage(tenant,dates);
    if (raw->'total'->>'input')::int<>8 or (raw->'total'->>'output')::int<>4 or
        (raw->'total'->>'accounted')::int<>12 or jsonb_array_length(raw->'quota')<>1 then
        raise exception 'Usage settlement aggregate incorrect: %',raw;
    end if;
    perform public.support_conversation(tenant,sid,'write','{"action":"delete"}');
    if (public.support_lead(tenant,lead,'read')->>'conversation_id') is not null then
        raise exception 'Retention did not detach the related lead';
    end if;
    perform public.support_lead(tenant,lead,'write','{"action":"delete"}');
end
$$;
rollback;
