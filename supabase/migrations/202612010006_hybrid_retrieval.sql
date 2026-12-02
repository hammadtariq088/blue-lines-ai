-- Both rankings operate on the same scoped, model-matched chunks. Existing PDF rows are read as-is.
create function private.knowledge_hybrid_rank(tenant uuid,site uuid,bot uuid,selected_source_ids jsonb,
    query_vector text,query_text text,model text,threshold double precision) returns jsonb
language plpgsql stable set search_path='' as $$
declare
    v extensions.vector(1536);
begin
    if model is null or length(model) not between 1 and 120 or threshold is null or threshold not between 0.3 and 1
       or (query_vector is not null and (query_text is null or length(query_text) not between 1 and 2000)) then
        raise exception 'knowledge_invalid' using errcode='22023';
    end if;
    if query_vector is not null then
        v := query_vector::extensions.vector(1536);
        if extensions.vector_norm(v)=0 then raise exception 'knowledge_invalid' using errcode='22023'; end if;
    end if;

    return (
        with terms as (
            -- Ignore conversational filler and the registered site name for keyword matching.
            select coalesce(array_agg(lexeme),'{}'::text[]) as lexemes,
                string_agg(quote_literal(lexeme),' | ')::tsquery as query
            from public.websites w
            cross join lateral unnest(tsvector_to_array(to_tsvector('pg_catalog.english',coalesce(query_text,'')))) as t(lexeme)
            where w.organization_id=tenant and w.id=site
                and strpos(t.lexeme,chr(92))=0
                and t.lexeme<>all(tsvector_to_array(to_tsvector('pg_catalog.english',w.name)))
                and t.lexeme<>all(array['also','busi','compani','detail','help','inform','know','more','pleas','question','tell','want'])
        ), scoped as materialized (
            select d.id as document_id,d.title,d.source_url,c.id as chunk_id,
                left(c.content,1400) as text,c.embedding
            from public.knowledge_sources s
            join public.websites w on w.organization_id=s.organization_id and w.id=s.website_id
            join public.documents d on d.organization_id=s.organization_id and d.knowledge_source_id=s.id
            left join public.document_chunks c on c.organization_id=d.organization_id and c.document_id=d.id
                and c.embedding is not null and extensions.vector_norm(c.embedding)>0 and length(btrim(c.content))>0
            where s.organization_id=tenant and s.website_id=site and s.chatbot_id=bot and s.status='ready'
                and (selected_source_ids is null or selected_source_ids ? s.id::text)
                and (s.source_type not in ('url','sitemap') or s.indexed_website_url=w.url)
                and d.embedding_model=model
        ), searchable as materialized (
            select s.*,to_tsvector('pg_catalog.english',s.text) as fts,
                1-(s.embedding operator(extensions.<=>) v) as semantic_score
            from scoped s where v is not null and s.chunk_id is not null
        ), features as (
            select s.chunk_id,s.document_id,s.text,s.title,s.source_url,s.semantic_score,
                count_matches.matched as matched_terms,cardinality(t.lexemes) as query_terms,
                coalesce(ts_rank_cd(s.fts,t.query,32),0)::double precision as keyword_score
            from searchable s cross join terms t
            cross join lateral (
                select count(*) as matched from unnest(t.lexemes) x(term)
                where s.fts @@ t.query and x.term=any(tsvector_to_array(s.fts))
            ) count_matches
        ), ranked as (
            select f.*,rank() over (order by f.semantic_score desc) as semantic_rank,
                rank() over (order by f.matched_terms desc,f.keyword_score desc) as keyword_rank,
                (f.matched_terms>=2 and f.matched_terms*4>=f.query_terms*3) as strong_keywords
            from features f
        ), fused as (
            select r.*,
                (case when r.semantic_score>=threshold then 0.60::double precision/(10+r.semantic_rank) else 0 end)
                + (case when r.matched_terms>0 then
                    0.40::double precision*r.matched_terms/r.query_terms/(10+r.keyword_rank) else 0 end) as combined_score,
                case when r.semantic_score>=threshold and r.strong_keywords then 'both'
                     when r.semantic_score>=threshold then 'semantic'
                     when r.strong_keywords then 'keyword'
                     else 'rejected' end as admission
            from ranked r
        ), dedup as (
            select distinct on (f.text) f.* from fused f
            order by f.text,(f.admission<>'rejected') desc,f.combined_score desc,f.semantic_score desc,f.chunk_id
        ), candidates as materialized (
            select * from dedup
            order by (admission<>'rejected') desc,combined_score desc,semantic_score desc,chunk_id limit 3
        ), totals as (
            select count(distinct document_id) as documents,count(chunk_id) as chunks from scoped
        ), matches as (
            select count(*) filter (where admission<>'rejected') as accepted,
                count(*) filter (where admission='keyword') as keyword_only from candidates
        )
        select jsonb_build_object(
            'report',jsonb_build_object(
                'strategy','hybrid','eligibleDocumentCount',t.documents,'eligibleChunkCount',t.chunks,
                'highestSimilarity',(select max(s.semantic_score) from searchable s),'threshold',threshold,
                'matchedPassageCount',m.accepted,'keywordOnlyPassageCount',m.keyword_only,
                'reason',case when t.chunks=0 then 'no_eligible_chunks'
                              when v is null then 'awaiting_query'
                              when m.accepted=0 then 'below_threshold' else 'matched' end,
                'comparison',case when v is null then '[]'::jsonb else (
                    select jsonb_agg(jsonb_build_object('threshold',c.cutoff,'matchedPassageCount',
                        (select least(count(distinct s.text),3) from searchable s where s.semantic_score>=c.cutoff)) order by c.cutoff)
                    from (select distinct unnest(array[0.55,0.65,0.72,0.8,threshold]) as cutoff) c
                ) end,
                'candidates',coalesce((
                    select jsonb_agg(jsonb_build_object('title',p.title,'score',p.semantic_score,
                        'keywordScore',p.keyword_score,'combinedScore',p.combined_score,'admission',p.admission)
                        order by (p.admission<>'rejected') desc,p.combined_score desc,p.semantic_score desc,p.chunk_id)
                    from candidates p
                ),'[]'::jsonb)
            ),
            'passages',coalesce((
                select jsonb_agg(jsonb_build_object('documentId',p.document_id,'text',p.text,'title',p.title,
                    'url',p.source_url,'score',p.semantic_score) order by p.combined_score desc,p.semantic_score desc,p.chunk_id)
                from candidates p where p.admission<>'rejected'
            ),'[]'::jsonb)
        ) from totals t cross join matches m
    );
end;
$$;

create function public.knowledge_hybrid_search(tenant uuid,site uuid,actor uuid,bot uuid,thread uuid,
    query_vector text,query_text text,embedding_model text,threshold double precision) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare selection jsonb;
begin
    perform private.assert_chat_test_scope(tenant,site,actor);
    if not private.knowledge_thread(tenant,site,actor,bot,thread) then
        raise exception 'knowledge_not_found' using errcode='P0002';
    end if;
    select case when b.draft_ai is null then null else coalesce(b.draft_ai->'knowledgeSourceIds','[]'::jsonb) end
    into selection from public.chatbots b where b.organization_id=tenant and b.website_id=site and b.id=bot;
    return private.knowledge_hybrid_rank(tenant,site,bot,selection,query_vector,query_text,embedding_model,threshold);
end;
$$;

create function public.widget_hybrid_search(sid uuid,tenant uuid,site uuid,bot uuid,request_origin text,uses_live boolean,
    query_vector text,query_text text,embedding_model text,threshold double precision) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b public.chatbots%rowtype; response jsonb;
begin
    b := private.widget_scope(sid,tenant,site,bot,request_origin,uses_live);
    if not uses_live then raise exception 'widget_invalid' using errcode='22023'; end if;
    response := private.knowledge_hybrid_rank(tenant,site,bot,coalesce(b.published_ai->'knowledgeSourceIds','[]'::jsonb),
        query_vector,query_text,embedding_model,threshold);
    if query_vector is null then
        return to_jsonb((response#>>'{report,eligibleChunkCount}')::bigint>0);
    end if;
    return response->'passages';
end;
$$;

revoke all on function private.knowledge_hybrid_rank(uuid,uuid,uuid,jsonb,text,text,text,double precision) from public,anon,authenticated;
revoke all on function public.knowledge_hybrid_search(uuid,uuid,uuid,uuid,uuid,text,text,text,double precision),
    public.widget_hybrid_search(uuid,uuid,uuid,uuid,text,boolean,text,text,text,double precision) from public,anon,authenticated;
grant execute on function public.knowledge_hybrid_search(uuid,uuid,uuid,uuid,uuid,text,text,text,double precision),
    public.widget_hybrid_search(uuid,uuid,uuid,uuid,text,boolean,text,text,text,double precision) to service_role;
