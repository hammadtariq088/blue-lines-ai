-- Run on a disposable database with Phase 5 migrations. All fixtures roll back.
begin;
insert into auth.users(id,email) values
 ('a5111111-1111-4111-8111-111111111111','builder-owner@example.invalid'),
 ('b5111111-1111-4111-8111-111111111111','builder-support@example.invalid'),
 ('c5111111-1111-4111-8111-111111111111','builder-other@example.invalid');
insert into public.organizations(id,name) values
 ('a5222222-2222-4222-8222-222222222222','Builder fixture A'),
 ('c5222222-2222-4222-8222-222222222222','Builder fixture C');
insert into public.organization_members(organization_id,user_id,role) values
 ('a5222222-2222-4222-8222-222222222222','a5111111-1111-4111-8111-111111111111','organization_owner'),
 ('a5222222-2222-4222-8222-222222222222','b5111111-1111-4111-8111-111111111111','support_agent'),
 ('c5222222-2222-4222-8222-222222222222','c5111111-1111-4111-8111-111111111111','organization_owner');
insert into public.websites(id,organization_id,name,url) values
 ('a5333333-3333-4333-8333-333333333333','a5222222-2222-4222-8222-222222222222','Authorized site','https://builder-a.example'),
 ('a6333333-3333-4333-8333-333333333333','a5222222-2222-4222-8222-222222222222','Different site','https://builder-b.example');

insert into public.chatbots(id,organization_id,website_id,name) values
 ('a6444444-4444-8444-8444-444444444444','a5222222-2222-4222-8222-222222222222','a5333333-3333-4333-8333-333333333333','A second chatbot');
insert into public.knowledge_sources(id,organization_id,website_id,chatbot_id,kind,source_type,title) values
 ('a6555555-5555-8555-8555-555555555555','a5222222-2222-4222-8222-222222222222','a5333333-3333-4333-8333-333333333333',
  'a6444444-4444-8444-8444-444444444444','text','manual','Wrong chatbot source');

set local role authenticated;
select set_config('request.jwt.claim.sub','a5111111-1111-4111-8111-111111111111',true);
do $$
declare
    tenant uuid := 'a5222222-2222-4222-8222-222222222222'; site uuid := 'a5333333-3333-4333-8333-333333333333';
    w jsonb := '{"name":"Fixture bot","description":"","avatar":null,"logo":null,"primary":"#2459e0","header":"#183978",
      "background":"#f5f7fb","assistantBubble":"#ffffff","visitorBubble":"#dbe7ff","welcome":"Hello","suggestions":["Question?"],
      "placeholder":"Type here","icon":"message","position":"right","width":360,"height":520,"radius":20,"theme":"light","language":"en",
      "supportMessage":"Contact us","whatsapp":"","email":"","leads":{"enabled":false,"name":true,"email":true,"consent":""},
      "privacyUrl":"","showBranding":true,"domains":["builder-a.example"]}';
    a jsonb := '{"personality":"friendly","instructions":"Fixture private instructions","dailyTokens":20000,"knowledgeDailyTokens":30000,"catalogDailyTokens":40000,"monthlyUsd":12.50,"requestsPerMinute":2,"knowledgeSourceIds":[]}';
    bot uuid; duplicate uuid; detail jsonb;
begin
    bot := (public.chatbot_builder(tenant,site,'save',null,jsonb_build_object('revision',0,'draft',jsonb_build_object('widget',w,'ai',a)))->>'id')::uuid;
    perform set_config('builder.test_bot',bot::text,true);
    detail := public.chatbot_builder(tenant,site,'detail',bot,'{}');
    if detail->'draft' is distinct from jsonb_build_object('widget',w,'ai',a) then raise exception 'Draft persistence failed'; end if;
    begin
        perform public.chatbot_builder(tenant,site,'save',bot,jsonb_build_object('revision',1,'draft',jsonb_build_object('widget',w,
            'ai',jsonb_set(a,'{knowledgeSourceIds}','["a6555555-5555-8555-8555-555555555555"]'))));
        raise exception 'Another chatbot source accepted';
    exception when invalid_parameter_value then null; end;
    begin
        perform public.chatbot_builder(tenant,site,'save',bot,jsonb_build_object('revision',1,'draft',jsonb_build_object('widget',w||'{"code":"script"}','ai',a)));
        raise exception 'Unknown widget key accepted';
    exception when invalid_parameter_value then null; end;
    begin
        perform public.chatbot_builder(tenant,'a6333333-3333-4333-8333-333333333333','detail',bot,'{}');
        raise exception 'Cross-website lookup succeeded';
    exception when no_data_found then null; end;
    perform public.chatbot_builder(tenant,site,'publish',bot,'{"revision":1}');
    begin
        perform public.chatbot_builder(tenant,site,'publish',bot,'{"revision":1}');
        raise exception 'Stale revision published';
    exception when serialization_failure then null; end;
    perform public.chatbot_builder(tenant,site,'save',bot,jsonb_build_object('revision',2,'draft',jsonb_build_object(
        'widget',jsonb_set(w,'{welcome}','"Draft only"'),'ai',jsonb_set(a,'{dailyTokens}','22000'))));
    duplicate := (public.chatbot_builder(tenant,site,'duplicate',bot,'{"revision":3}')->>'id')::uuid;
    if duplicate=bot or public.chatbot_builder(tenant,site,'detail',duplicate,'{}')->>'publishedAt' is not null then
        raise exception 'Duplicate inherited published state';
    end if;
    perform public.chatbot_builder(tenant,site,'delete',duplicate,'{"revision":1}');
    perform public.chatbot_builder(tenant,site,'disable',bot,'{"revision":3}');
    begin
        perform draft_ai from public.chatbots;
        raise exception 'Private configuration column was readable';
    exception when insufficient_privilege then null; end;
end;
$$;

select set_config('request.jwt.claim.sub','b5111111-1111-4111-8111-111111111111',true);
do $$ begin
    begin
        perform public.chatbot_builder('a5222222-2222-4222-8222-222222222222','a5333333-3333-4333-8333-333333333333','list',null,'{}');
        raise exception 'Support agent could read builder settings';
    exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claim.sub','c5111111-1111-4111-8111-111111111111',true);
do $$ begin
    begin
        perform public.chatbot_builder('a5222222-2222-4222-8222-222222222222','a5333333-3333-4333-8333-333333333333','list',null,'{}');
        raise exception 'Other tenant could read builder settings';
    exception when insufficient_privilege then null; end;
end $$;

reset role;
do $$
declare bot public.chatbots%rowtype;
begin
    select * into bot from public.chatbots where id=current_setting('builder.test_bot')::uuid;
    if bot.draft_widget->>'welcome' <> 'Draft only' or bot.published_widget->>'welcome' <> 'Hello'
       or bot.status <> 'paused' or bot.published_widget ? 'instructions'
       or bot.published_ai->>'instructions' <> 'Fixture private instructions'
       or bot.configuration->'internalChat'->>'dailyTokens' <> '22000' then
        raise exception 'Snapshot separation, disable state, or engine projection failed';
    end if;
    if private.builder_selects_source(bot.id,'a6555555-5555-8555-8555-555555555555') then
        raise exception 'Unselected source passed the RAG selection gate';
    end if;
end;
$$;
rollback;
