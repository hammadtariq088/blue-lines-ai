-- Phase 1 foundation. Run with the Supabase migration owner.
create schema if not exists extensions;
create extension if not exists vector with schema extensions;
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;
create type public.organization_role as enum ('organization_owner','organization_admin','support_agent');
create table public.profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 display_name text,
 platform_role text check (platform_role is null or platform_role = 'platform_admin'),
 created_at timestamptz not null default now()
);
create table public.organizations (
 id uuid primary key default gen_random_uuid(), name text not null check (length(trim(name)) between 2 and 120),
 created_at timestamptz not null default now()
);
create table public.organization_members (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 user_id uuid not null references public.profiles(id) on delete cascade,
 role public.organization_role not null default 'support_agent',
 created_at timestamptz not null default now(), primary key(organization_id,user_id)
);
create index organization_members_user_idx on public.organization_members(user_id,organization_id);
create table public.websites (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
 name text not null check(length(trim(name)) between 2 and 120), url text not null check(url ~ '^https?://' and length(url) <= 2048),
 created_at timestamptz not null default now(), unique(organization_id,id), unique(organization_id,url)
);
create table public.chatbots (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, website_id uuid not null, name text not null, status text not null default 'draft' check(status in ('draft','active','paused')), configuration jsonb not null default '{}'::jsonb, foreign key(organization_id,website_id) references public.websites(organization_id,id) on delete cascade, created_at timestamptz not null default now(), unique(organization_id,id));
create table public.knowledge_sources (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, website_id uuid not null, kind text not null check(kind in ('upload','url','text')), location text, status text not null default 'pending', foreign key(organization_id,website_id) references public.websites(organization_id,id) on delete cascade, created_at timestamptz not null default now(), unique(organization_id,id));
create table public.documents (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, knowledge_source_id uuid not null, storage_path text, title text not null, foreign key(organization_id,knowledge_source_id) references public.knowledge_sources(organization_id,id) on delete cascade, created_at timestamptz not null default now(), unique(organization_id,id));
create table public.document_chunks (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, document_id uuid not null, content text not null, embedding extensions.vector(1536), chunk_index integer not null check(chunk_index >= 0), foreign key(organization_id,document_id) references public.documents(organization_id,id) on delete cascade, unique(organization_id,document_id,chunk_index), created_at timestamptz not null default now(), unique(organization_id,id));
create table public.conversations (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, chatbot_id uuid not null, status text not null default 'open' check(status in ('open','closed')), foreign key(organization_id,chatbot_id) references public.chatbots(organization_id,id) on delete cascade, created_at timestamptz not null default now(), unique(organization_id,id));
create table public.messages (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, conversation_id uuid not null, role text not null check(role in ('user','assistant','system','agent')), content text not null, foreign key(organization_id,conversation_id) references public.conversations(organization_id,id) on delete cascade, created_at timestamptz not null default now(), unique(organization_id,id));
create table public.leads (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, website_id uuid not null, conversation_id uuid, name text, email text, foreign key(organization_id,website_id) references public.websites(organization_id,id) on delete cascade, foreign key(organization_id,conversation_id) references public.conversations(organization_id,id), created_at timestamptz not null default now(), unique(organization_id,id));
create table public.integrations (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, website_id uuid not null, provider text not null, credentials_encrypted text not null check(credentials_encrypted like 'v1.%'), foreign key(organization_id,website_id) references public.websites(organization_id,id) on delete cascade, unique(organization_id,website_id,provider), created_at timestamptz not null default now(), unique(organization_id,id));
create table public.api_keys (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, name text not null, key_hash text not null unique check(key_hash ~ '^[0-9a-f]{64}$'), key_prefix text not null, revoked_at timestamptz, expires_at timestamptz, created_at timestamptz not null default now(), unique(organization_id,id));
create table public.usage_logs (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, event_type text not null, quantity bigint not null check(quantity >= 0), metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(), unique(organization_id,id));
create table public.subscriptions (id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade, status text not null default 'inactive', plan text not null default 'unassigned', external_reference text, unique(organization_id), created_at timestamptz not null default now(), unique(organization_id,id));
create index websites_tenant_created_idx on public.websites(organization_id,created_at desc);
create index chatbots_tenant_created_idx on public.chatbots(organization_id,created_at desc);
create index knowledge_sources_tenant_created_idx on public.knowledge_sources(organization_id,created_at desc);
create index documents_tenant_created_idx on public.documents(organization_id,created_at desc);
create index document_chunks_tenant_created_idx on public.document_chunks(organization_id,created_at desc);
create index conversations_tenant_created_idx on public.conversations(organization_id,created_at desc);
create index messages_tenant_created_idx on public.messages(organization_id,created_at desc);
create index leads_tenant_created_idx on public.leads(organization_id,created_at desc);
create index integrations_tenant_created_idx on public.integrations(organization_id,created_at desc);
create index api_keys_tenant_created_idx on public.api_keys(organization_id,created_at desc);
create index usage_logs_tenant_created_idx on public.usage_logs(organization_id,created_at desc);
create index subscriptions_tenant_created_idx on public.subscriptions(organization_id,created_at desc);
create index chatbots_parent_idx on public.chatbots(organization_id,website_id);
create index knowledge_sources_parent_idx on public.knowledge_sources(organization_id,website_id);
create index documents_parent_idx on public.documents(organization_id,knowledge_source_id);
create index document_chunks_parent_idx on public.document_chunks(organization_id,document_id);
create index conversations_parent_idx on public.conversations(organization_id,chatbot_id);
create index messages_parent_idx on public.messages(organization_id,conversation_id);
create index leads_parent_idx on public.leads(organization_id,conversation_id);
create index document_chunks_embedding_idx on public.document_chunks using hnsw (embedding extensions.vector_cosine_ops);
-- Profile creation never trusts user-editable metadata for authorization.
create function private.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$
begin insert into public.profiles(id) values(new.id); return new; end; $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function private.handle_new_user();
insert into public.profiles(id) select id from auth.users on conflict do nothing;
create function private.is_platform_admin() returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.profiles where id = (select auth.uid()) and platform_role = 'platform_admin'); $$;
create function private.has_org_role(org uuid, allowed_roles public.organization_role[] default array['organization_owner','organization_admin','support_agent']::public.organization_role[]) returns boolean language sql stable security definer set search_path = '' as $$
 select private.is_platform_admin() or exists(select 1 from public.organization_members where organization_id=org and user_id=(select auth.uid()) and role=any(allowed_roles)); $$;
revoke all on all functions in schema private from public, anon;
grant execute on function private.is_platform_admin() to authenticated;
grant execute on function private.has_org_role(uuid,public.organization_role[]) to authenticated;
-- Atomic bootstrap: the caller becomes owner; caller cannot nominate someone else.
create function public.create_organization(organization_name text) returns public.organizations language plpgsql security definer set search_path = '' as $$
declare result public.organizations;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
 insert into public.organizations(name) values(trim(organization_name)) returning * into result;
 insert into public.organization_members(organization_id,user_id,role) values(result.id,auth.uid(),'organization_owner');
 return result;
end; $$;
revoke all on function public.create_organization(text) from public,anon;
grant execute on function public.create_organization(text) to authenticated;
alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
alter table public.organizations enable row level security;
revoke all on public.organizations from anon, authenticated;
alter table public.organization_members enable row level security;
revoke all on public.organization_members from anon, authenticated;
alter table public.websites enable row level security;
revoke all on public.websites from anon, authenticated;
alter table public.chatbots enable row level security;
revoke all on public.chatbots from anon, authenticated;
alter table public.knowledge_sources enable row level security;
revoke all on public.knowledge_sources from anon, authenticated;
alter table public.documents enable row level security;
revoke all on public.documents from anon, authenticated;
alter table public.document_chunks enable row level security;
revoke all on public.document_chunks from anon, authenticated;
alter table public.conversations enable row level security;
revoke all on public.conversations from anon, authenticated;
alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
alter table public.leads enable row level security;
revoke all on public.leads from anon, authenticated;
alter table public.integrations enable row level security;
revoke all on public.integrations from anon, authenticated;
alter table public.api_keys enable row level security;
revoke all on public.api_keys from anon, authenticated;
alter table public.usage_logs enable row level security;
revoke all on public.usage_logs from anon, authenticated;
alter table public.subscriptions enable row level security;
revoke all on public.subscriptions from anon, authenticated;
grant select on public.profiles to authenticated;
grant update(display_name) on public.profiles to authenticated;
create policy profiles_read on public.profiles for select to authenticated using(id=(select auth.uid()) or private.is_platform_admin());
create policy profiles_update on public.profiles for update to authenticated using(id=(select auth.uid())) with check(id=(select auth.uid()));
grant select,update,delete on public.organizations to authenticated;
create policy organizations_read on public.organizations for select to authenticated using(private.has_org_role(id));
create policy organizations_update on public.organizations for update to authenticated using(private.has_org_role(id,array['organization_owner','organization_admin']::public.organization_role[])) with check(private.has_org_role(id,array['organization_owner','organization_admin']::public.organization_role[]));
create policy organizations_delete on public.organizations for delete to authenticated using(private.has_org_role(id,array['organization_owner']::public.organization_role[]));
-- Membership mutation is deliberately reserved to trusted SQL administration in Phase 1.
grant select on public.organization_members to authenticated;
create policy members_read on public.organization_members for select to authenticated using(private.has_org_role(organization_id));
grant select on public.websites to authenticated;
create policy websites_read on public.websites for select to authenticated using(private.has_org_role(organization_id));
grant insert,update,delete on public.websites to authenticated;
create policy websites_insert on public.websites for insert to authenticated  with check(private.has_org_role(organization_id,array['organization_owner','organization_admin']::public.organization_role[]));
create policy websites_update on public.websites for update to authenticated using(private.has_org_role(organization_id,array['organization_owner','organization_admin']::public.organization_role[])) with check(private.has_org_role(organization_id,array['organization_owner','organization_admin']::public.organization_role[]));
create policy websites_delete on public.websites for delete to authenticated using(private.has_org_role(organization_id,array['organization_owner','organization_admin']::public.organization_role[])) ;
grant select on public.chatbots to authenticated;
create policy chatbots_read on public.chatbots for select to authenticated using(private.has_org_role(organization_id));
grant select on public.knowledge_sources to authenticated;
create policy knowledge_sources_read on public.knowledge_sources for select to authenticated using(private.has_org_role(organization_id));
grant select on public.documents to authenticated;
create policy documents_read on public.documents for select to authenticated using(private.has_org_role(organization_id));
grant select on public.document_chunks to authenticated;
create policy document_chunks_read on public.document_chunks for select to authenticated using(private.has_org_role(organization_id));
grant select on public.conversations to authenticated;
create policy conversations_read on public.conversations for select to authenticated using(private.has_org_role(organization_id));
grant select on public.messages to authenticated;
create policy messages_read on public.messages for select to authenticated using(private.has_org_role(organization_id));
grant select on public.leads to authenticated;
create policy leads_read on public.leads for select to authenticated using(private.has_org_role(organization_id));
grant select on public.usage_logs to authenticated;
create policy usage_logs_read on public.usage_logs for select to authenticated using(private.has_org_role(organization_id));
grant select on public.subscriptions to authenticated;
create policy subscriptions_read on public.subscriptions for select to authenticated using(private.has_org_role(organization_id));
-- Backend workers in future phases must use explicit tenant scopes. Service role bypasses RLS.
grant all on public.profiles, public.organizations, public.organization_members, public.websites, public.chatbots, public.knowledge_sources, public.documents, public.document_chunks, public.conversations, public.messages, public.leads, public.integrations, public.api_keys, public.usage_logs, public.subscriptions to service_role;
