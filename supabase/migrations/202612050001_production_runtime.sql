-- Readiness uses the public key and returns only the deployed vector schema contract.
create function public.deployment_readiness() returns integer
language sql stable security definer set search_path='' as $$ select public.knowledge_dimensions() $$;
revoke all on function public.deployment_readiness() from public;
grant execute on function public.deployment_readiness() to anon, authenticated;

-- Test conversations use the verified user's JWT. Chat execution and settlement
-- stay on the server-only RPCs with a server-controlled project budget.
create function public.manage_test_conversation(tenant uuid,site uuid,bot uuid,thread uuid,operation text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
    if operation is null or operation not in ('create_thread','close_thread') then
        raise exception 'chat_test_invalid' using errcode='22023';
    end if;
    return public.chat_test_manage(tenant,site,auth.uid(),operation,bot,thread,'{}'::jsonb);
end;
$$;
revoke all on function public.manage_test_conversation(uuid,uuid,uuid,uuid,text) from public,anon;
grant execute on function public.manage_test_conversation(uuid,uuid,uuid,uuid,text) to authenticated;

-- Attachment writes are insert-only, bound to an existing source and restricted
-- to administrators of its website. Download and cleanup remain worker operations.
create function private.can_upload_knowledge_object(object_name text) returns boolean
language sql volatile security definer set search_path='' as $$
    select exists (
        select 1 from public.knowledge_sources k
        join public.organization_members m on m.organization_id=k.organization_id
        where k.storage_key=object_name and k.source_type in ('pdf','txt') and not k.file_ready
          and m.user_id=auth.uid() and m.role in ('organization_owner','organization_admin')
        for key share of k
    )
$$;
revoke all on function private.can_upload_knowledge_object(text) from public,anon;
grant execute on function private.can_upload_knowledge_object(text) to authenticated;
-- Separate the INSERT restriction so SELECT, UPDATE and DELETE stay private.
drop policy knowledge_private_bucket on storage.objects;
create policy knowledge_private_read on storage.objects as restrictive for select to anon,authenticated
using (bucket_id <> 'knowledge-documents');
create policy knowledge_private_update on storage.objects as restrictive for update to anon,authenticated
using (bucket_id <> 'knowledge-documents') with check (bucket_id <> 'knowledge-documents');
create policy knowledge_private_delete on storage.objects as restrictive for delete to anon,authenticated
using (bucket_id <> 'knowledge-documents');
create policy knowledge_private_anon_insert on storage.objects as restrictive for insert to anon
with check (bucket_id <> 'knowledge-documents');
create policy knowledge_tenant_insert_scope on storage.objects as restrictive for insert to authenticated
with check (bucket_id <> 'knowledge-documents' or private.can_upload_knowledge_object(name));
create policy knowledge_tenant_insert on storage.objects for insert to authenticated
with check (bucket_id = 'knowledge-documents');

create function public.manage_knowledge_source(tenant uuid,site uuid,source uuid,operation text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare clean jsonb := '{}'::jsonb; attachment text;
begin
    perform private.assert_chat_test_scope(tenant,site,auth.uid());
    if operation is null or operation not in ('create','edit','detail','uploaded','cancel','delete') then
        raise exception 'knowledge_invalid' using errcode='22023';
    end if;
    if operation in ('create','edit') then
        if jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>32000 then
            raise exception 'knowledge_invalid' using errcode='22023';
        end if;
        clean := jsonb_build_object('type',payload->>'type','bot',payload->>'bot','title',payload->>'title',
            'text',case when payload->>'type' in ('manual','faq') then payload->>'text' end,
            'location',case when payload->>'type' in ('url','sitemap') then payload->>'location' end);
    elsif operation='uploaded' then
        select k.storage_key into attachment from public.knowledge_sources k
        where k.organization_id=tenant and k.website_id=site and k.id=source for update;
        if attachment is null or not exists (
            select 1 from storage.objects o where o.bucket_id='knowledge-documents' and o.name=attachment
        ) then
            raise exception 'knowledge_invalid' using errcode='22023';
        end if;
    end if;
    return public.knowledge_manage(tenant,site,auth.uid(),operation,source,clean);
end;
$$;
revoke all on function public.manage_knowledge_source(uuid,uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.manage_knowledge_source(uuid,uuid,uuid,text,jsonb) to authenticated;
