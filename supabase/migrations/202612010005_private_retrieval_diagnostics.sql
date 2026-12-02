-- Private dashboard tests use the saved draft. The inventory and the scorer use the same corpus.
create function private.knowledge_retrieval(tenant uuid,site uuid,bot uuid,model text,
    query_vector text,threshold double precision) returns jsonb
language plpgsql stable set search_path='' as $$
declare
    draft jsonb;
    v extensions.vector(1536);
begin
    if model is null or length(model) not between 1 and 120 or threshold is null or threshold not between 0.3 and 1 then
        raise exception 'knowledge_invalid' using errcode='22023';
    end if;
    select b.draft_ai into draft from public.chatbots b
    where b.organization_id=tenant and b.website_id=site and b.id=bot;
    if not found then raise exception 'knowledge_not_found' using errcode='P0002'; end if;
    if query_vector is not null then
        v := query_vector::extensions.vector(1536);
        if extensions.vector_norm(v)=0 then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    end if;

    return (
        with sources as materialized (
            select s.id,coalesce(left(s.title,180),'Untitled source') as title,coalesce(s.source_type,s.kind) as source_type,s.status,
                (draft is null or coalesce((draft->'knowledgeSourceIds') ? s.id::text,false)) as selected,
                (s.source_type not in ('url','sitemap') or
                    (s.indexed_website_url is not null and s.indexed_website_url=w.url)) is true as current_website
            from public.knowledge_sources s join public.websites w on w.organization_id=s.organization_id and w.id=s.website_id
            where s.organization_id=tenant and s.website_id=site and s.chatbot_id=bot
        ), indexed as materialized (
            select s.id as source_id,d.id as document_id,d.embedding_model,d.title,d.source_url,
                c.id as chunk_id,c.content,c.embedding,
                (s.selected and s.status='ready' and s.current_website and d.embedding_model=model) is true as eligible_document,
                (c.embedding is not null and extensions.vector_norm(c.embedding)>0 and length(btrim(c.content))>0) is true as usable_chunk
            from sources s
            join public.documents d on d.organization_id=tenant and d.knowledge_source_id=s.id
            left join public.document_chunks c on c.organization_id=tenant and c.document_id=d.id
        ), totals as (
            select count(distinct document_id) filter (where eligible_document) as documents,
                count(*) filter (where eligible_document and usable_chunk) as chunks
            from indexed
        ), scored as (
            select chunk_id,left(content,1400) as text,title,source_url,
                1-(embedding operator(extensions.<=>) v) as score
            from indexed where v is not null and eligible_document and usable_chunk
        ), dedup as (
            select distinct on (q.text) q.* from scored q order by q.text,q.score desc,q.chunk_id
        ), top_passages as materialized (
            select * from dedup order by score desc,chunk_id limit 3
        ), source_stats as (
            select source_id,count(distinct document_id) as documents,count(chunk_id) as chunks,count(embedding) as embeddings,
                coalesce(array_agg(distinct embedding_model order by embedding_model) filter (where embedding_model is not null), '{}') as models,
                count(*) filter (where eligible_document and usable_chunk) as eligible_chunks,
                coalesce(sum(length(content)),0) as chars,
                count(*) filter (where chunk_id is not null and
                    (content !~ '[[:alnum:]]' or position(chr(65533) in content)>0)) as suspect
            from indexed where v is null group by source_id
        )
        select jsonb_build_object(
            'report',jsonb_build_object(
                'eligibleDocumentCount',t.documents,'eligibleChunkCount',t.chunks,
                'highestSimilarity',(select max(p.score) from top_passages p),'threshold',threshold,
                'matchedPassageCount',(select count(*) from top_passages p where p.score>=threshold),
                'reason',case
                    when not exists(select 1 from sources) then 'no_sources'
                    when not exists(select 1 from sources s where s.selected) then 'excluded_by_draft'
                    when not exists(select 1 from sources s where s.selected and s.status='ready') then 'source_not_ready'
                    when not exists(select 1 from sources s where s.selected and s.status='ready' and s.current_website) then 'website_url_changed'
                    when not exists(select 1 from indexed i join sources s on s.id=i.source_id
                        where s.selected and s.status='ready' and s.current_website) then 'no_indexed_documents'
                    when t.documents=0 then 'embedding_model_mismatch'
                    when t.chunks=0 then 'no_eligible_chunks'
                    when v is null then 'awaiting_query'
                    when not exists(select 1 from top_passages p where p.score>=threshold) then 'below_threshold'
                    else 'matched' end,
                'comparison',case when v is null then '[]'::jsonb else (
                    select jsonb_agg(jsonb_build_object('threshold',c.cutoff,'matchedPassageCount',
                        (select count(*) from top_passages p where p.score>=c.cutoff)) order by c.cutoff)
                    from (select distinct unnest(array[0.55,0.65,0.72,0.8,threshold]) as cutoff) c
                ) end,
                'candidates',coalesce((
                    select jsonb_agg(jsonb_build_object('title',p.title,'score',p.score) order by p.score desc,p.chunk_id)
                    from top_passages p
                ),'[]'::jsonb)
            ),
            'embeddingModel',model,'vectorDimensions',public.knowledge_dimensions(),
            'selectionMode',case when draft is null then 'legacy' else 'draft' end,
            'sources',case when v is not null then '[]'::jsonb else coalesce((
                select jsonb_agg(jsonb_build_object(
                    'id',s.id,'title',s.title,'type',s.source_type,'status',s.status,'selected',s.selected,'currentWebsite',s.current_website,
                    'indexedDocumentCount',coalesce(a.documents,0),'indexedChunkCount',coalesce(a.chunks,0),'embeddingCount',coalesce(a.embeddings,0),
                    'embeddingModels',coalesce(a.models,'{}'),'eligibleChunkCount',coalesce(a.eligible_chunks,0),
                    'indexedCharacters',coalesce(a.chars,0),'suspectTextChunkCount',coalesce(a.suspect,0)
                ) order by s.title,s.id)
                from sources s left join source_stats a on a.source_id=s.id
            ),'[]'::jsonb) end,
            'passages',coalesce((
                select jsonb_agg(jsonb_build_object('text',p.text,'title',p.title,'url',p.source_url,'score',p.score)
                    order by p.score desc,p.chunk_id) from top_passages p where p.score>=threshold
            ),'[]'::jsonb)
        ) from totals t
    );
end;
$$;

-- The browser can request inventory only. Derive membership from its verified JWT, and return aggregate data.
create function public.knowledge_retrieval_status(tenant uuid,site uuid,bot uuid,embedding_model text,threshold double precision)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
    perform private.assert_chat_test_scope(tenant,site,auth.uid());
    return private.knowledge_retrieval(tenant,site,bot,embedding_model,null,threshold)-'passages';
end;
$$;

-- Passages and scored reports are server-only, for open test threads owned by the verified actor.
create function public.knowledge_search_report(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid,
    query_vector text,embedding_model text,threshold double precision) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if not private.knowledge_thread(tenant,site,actor,bot,thread) then
        raise exception 'knowledge_not_found' using errcode='P0002';
    end if;
    return private.knowledge_retrieval(tenant,site,bot,embedding_model,query_vector,threshold);
end;
$$;

-- Keep the existing RPC contract for older development backends.
create or replace function public.knowledge_search(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid,
    query_vector text,embedding_model text,threshold double precision) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare response jsonb;
begin
    response := public.knowledge_search_report(tenant,site,actor,bot,thread,query_vector,embedding_model,threshold);
    if query_vector is null then
        return to_jsonb((response->'report'->>'eligibleChunkCount')::bigint>0);
    end if;
    return response->'passages';
end;
$$;

revoke all on function private.knowledge_retrieval(uuid,uuid,uuid,text,text,double precision) from public,anon,authenticated;
revoke all on function public.knowledge_retrieval_status(uuid,uuid,uuid,text,double precision) from public,anon;
grant execute on function public.knowledge_retrieval_status(uuid,uuid,uuid,text,double precision) to authenticated;
revoke all on function public.knowledge_search_report(uuid,uuid,uuid,uuid,uuid,text,text,double precision) from public,anon,authenticated;
grant execute on function public.knowledge_search_report(uuid,uuid,uuid,uuid,uuid,text,text,double precision) to service_role;
