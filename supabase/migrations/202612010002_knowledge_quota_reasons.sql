-- Preserve the reservation checks and return a fixed reason for each quota denial.
create or replace function public.knowledge_reserve(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid, job uuid,run uuid,
    amount integer, project_limit integer, mode text) returns uuid
language plpgsql security definer set search_path='' as $$
declare
    mark uuid; daily integer; j private.knowledge_jobs%rowtype; boundary timestamptz; moment timestamptz;
    chatbot_reserved bigint; project_reserved bigint;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if amount is null or amount not between 1 and 250000 or project_limit is null or project_limit not between 1 and 10000000
       or mode is null or mode not in ('embedding','context') then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
    if thread is null then
        select a.* into j from private.knowledge_jobs a where a.id=job and a.organization_id=tenant and a.website_id=site
            and a.actor=knowledge_reserve.actor and a.lease=run and a.state='processing' and a.expires_at > clock_timestamp()
            and exists(select 1 from public.knowledge_sources s where s.id=a.source_id and s.chatbot_id=bot and s.job_id=job)
            for update;
        if not found or mode <> 'embedding' then raise exception 'knowledge_busy' using errcode='55P03'; end if;
    elsif not private.knowledge_thread(tenant,site,actor,bot,thread) then
        raise exception 'knowledge_not_found' using errcode='P0002';
    end if;
    select (b.configuration->'internalChat'->>'dailyTokens')::integer into daily from public.chatbots b
    where b.organization_id=tenant and b.website_id=site and b.id=bot and b.status<>'paused';
    if daily is null then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    moment := clock_timestamp();
    boundary := date_trunc('day',moment,'UTC');
    select coalesce(sum(t.reserved_tokens) filter (where t.chatbot_id=bot),0),
           coalesce(sum(t.reserved_tokens),0)
    into chatbot_reserved,project_reserved
    from private.chat_test_turns t where t.created_at>=boundary;
    if chatbot_reserved+amount>daily and project_reserved+amount>project_limit then
        raise exception 'knowledge_both_budgets_exhausted' using errcode='54000';
    elsif chatbot_reserved+amount>daily then
        raise exception 'knowledge_chatbot_budget_exhausted' using errcode='54000';
    elsif project_reserved+amount>project_limit then
        raise exception 'knowledge_project_budget_exhausted' using errcode='54000';
    elsif mode='embedding' and (select count(*) from private.chat_test_turns t where t.chatbot_id=bot and t.operation='embedding'
        and t.created_at>moment-interval '1 minute')>=12 then
        raise exception 'knowledge_embedding_rate_exhausted' using errcode='54000';
    end if;
    -- Non-chat rows share the existing durable budget ledger without affecting conversation leases.
    insert into private.chat_test_turns(organization_id,chatbot_id,conversation_id,status,reserved_tokens,operation)
    values(tenant,bot,'00000000-0000-0000-0000-000000000000',case when mode='context' then 'completed' else 'pending' end,amount,mode)
    returning id into mark;
    return mark;
end;
$$;
