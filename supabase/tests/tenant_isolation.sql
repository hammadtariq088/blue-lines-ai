-- Run against a disposable Supabase database AFTER migrations, as postgres.
-- Real PostgreSQL/RLS assertions; all fixtures roll back.
begin;
insert into auth.users(id,email) values
 ('a1111111-1111-4111-8111-111111111111','tenant-a@example.invalid'),
 ('b2222222-2222-4222-8222-222222222222','tenant-b@example.invalid'),
 ('c3333333-3333-4333-8333-333333333333','support@example.invalid');
insert into public.organizations(id,name) values
 ('11111111-1111-4111-8111-111111111111','Tenant A'),('22222222-2222-4222-8222-222222222222','Tenant B');
insert into public.organization_members(organization_id,user_id,role) values
 ('11111111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','organization_owner'),
 ('22222222-2222-4222-8222-222222222222','b2222222-2222-4222-8222-222222222222','organization_owner'),
 ('11111111-1111-4111-8111-111111111111','c3333333-3333-4333-8333-333333333333','support_agent');
insert into public.websites(id,organization_id,name,url) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','Site A','https://a.example'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','Site B','https://b.example');
-- Composite FK prevents privileged jobs accidentally linking records across tenants.
do $$ begin
 begin
 insert into public.chatbots(organization_id,website_id,name) values('11111111-1111-4111-8111-111111111111','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Invalid');
 raise exception 'Cross-tenant foreign key was accepted';
 exception when foreign_key_violation then null; end;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','a1111111-1111-4111-8111-111111111111',true);
do $$ declare affected integer; created public.organizations; begin
 if (select count(*) from public.websites) <> 1 then raise exception 'Tenant website read isolation failed'; end if;
 if (select count(*) from public.organizations) <> 1 then raise exception 'Organization isolation failed'; end if;
 update public.websites set name='Forbidden' where id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 get diagnostics affected=row_count; if affected<>0 then raise exception 'Cross-tenant update succeeded'; end if;
 delete from public.websites where id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 get diagnostics affected=row_count; if affected<>0 then raise exception 'Cross-tenant delete succeeded'; end if;
 begin
 insert into public.websites(organization_id,name,url) values('22222222-2222-4222-8222-222222222222','Invalid','https://invalid.example');
 raise exception 'Cross-tenant insert succeeded'; exception when insufficient_privilege then null; end;
 begin
 update public.websites set organization_id='22222222-2222-4222-8222-222222222222' where id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 raise exception 'Tenant move succeeded'; exception when insufficient_privilege then null; end;
 begin
 update public.profiles set platform_role='platform_admin' where id=auth.uid();
 raise exception 'Privilege escalation succeeded'; exception when insufficient_privilege then null; end;
 begin
 update public.organization_members set role='organization_owner';
 raise exception 'Membership mutation succeeded'; exception when insufficient_privilege then null; end;
 begin
 perform * from public.integrations;
 raise exception 'Credential access succeeded'; exception when insufficient_privilege then null; end;
 begin
 perform * from public.api_keys;
 raise exception 'API key hash access succeeded'; exception when insufficient_privilege then null; end;
 insert into public.websites(organization_id,name,url) values('11111111-1111-4111-8111-111111111111','Allowed','https://allowed.example');
 select * into created from public.create_organization('Created atomically');
 if not exists(select 1 from public.organization_members where organization_id=created.id and user_id=auth.uid() and role='organization_owner') then raise exception 'Atomic ownership failed'; end if;
end $$;
select set_config('request.jwt.claim.sub','c3333333-3333-4333-8333-333333333333',true);
do $$ declare affected integer; begin
 if (select count(*) from public.websites) <> 2 then raise exception 'Support read failed'; end if;
 update public.websites set name='Forbidden';get diagnostics affected=row_count;
 if affected<>0 then raise exception 'Support write succeeded'; end if;
 begin
 insert into public.websites(organization_id,name,url) values('11111111-1111-4111-8111-111111111111','Invalid','https://support.example');
 raise exception 'Support insert succeeded'; exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.profiles set platform_role='platform_admin' where id='c3333333-3333-4333-8333-333333333333';
set local role authenticated;
do $$ begin
 if (select count(*) from public.websites) <> 3 then raise exception 'Platform admin global read failed'; end if;
 update public.websites set name='Admin updated' where id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 if not found then raise exception 'Platform admin global write failed'; end if;
end $$;
set local role anon;
do $$ begin
 begin perform * from public.websites; raise exception 'Anonymous read succeeded'; exception when insufficient_privilege then null; end;
 begin perform public.create_organization('Anonymous'); raise exception 'Anonymous RPC succeeded'; exception when insufficient_privilege then null; end;
end $$;
rollback;
