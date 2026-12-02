-- Read-only availability check for the loopback development API. No session or quota rows are created.
create function public.widget_connection_status(public_id uuid,host text) returns jsonb
language sql stable security definer set search_path='' as $$
    select b.published_widget
    from public.chatbots b
    where b.widget_public_id=public_id and b.status='active' and b.published_at is not null
        and b.published_ai is not null and (b.published_widget->'domains') ? host
$$;

revoke all on function public.widget_connection_status(uuid,text) from public,anon,authenticated;
grant execute on function public.widget_connection_status(uuid,text) to service_role;
