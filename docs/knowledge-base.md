# Phase 4 knowledge base

The Knowledge Base page manages manual business facts, FAQs, public website URLs and sitemaps, and private PDF or TXT files. Every source is assigned to one chatbot on the selected website. Website and organization records stay in the existing workspace. Phase 4 adds no public endpoints and schedules no jobs automatically.

## Private development setup

1. Use a designated disposable Supabase development project. Apply the repository migrations, including `202612010003_ai_quota_settlement.sql`, on that project only. Run `npm run test:db` with its disposable `TEST_DATABASE_URL` before enabling live work. Prior Phase 1 and Phase 3 live security and browser checks also remain open.
2. Set `KNOWLEDGE_ENABLED=true` and use that project's backend-only `SUPABASE_CHAT_RPC_SERVICE_KEY`. The API binds to loopback. Keep the dashboard and API private. Source management checks the caller's verified membership, site and source. SQL rechecks the caller for privileged state transitions. The browser cannot access the knowledge Storage bucket, raw documents, vectors, or worker RPCs.
3. To index, first configure and approve the Phase 3 development budget. Configure an OpenAI Embeddings model that accepts an explicit dimension of 1536 and set its current input price in `OPENAI_EMBEDDING_USD_PER_MILLION`. The worker verifies the database column type modifier and validates the dimensions and values returned by the SDK. Changing the model excludes prior vectors from retrieval until re-indexed. Setting `KNOWLEDGE_INGESTION_ENABLED=true` permits queueing and explicit workers.
4. For website jobs, also set `KNOWLEDGE_CRAWL_ENABLED=true` and `KNOWLEDGE_CRAWL_CONTACT` to an operator email. Create only sources whose public content you have permission to crawl and use. The registered website fixes the exact HTTPS hostname. The four existing sites are neither pre-queued nor whitelisted for automatic crawling.
5. For PDF ingestion, install current Poppler `pdftotext` and Linux `prlimit`. Run the worker as an unprivileged user in an isolated development environment with limited filesystem and network access. The extractor uses stdin/stdout, a limited environment, a memory and CPU limit, a 10-second timeout, and text from at most 50 pages. Image-only and protected PDFs may have no usable text. The app does not perform OCR.

## Queue and operate a job

On **Knowledge Base**, select a website with a configured private chatbot. Add a source, then select **Queue indexing**. The page displays the job identifier. Queueing only records intent in Supabase. Run one approved job with:

```bash
npm run knowledge:ingest -w @blue-lines/backend -- JOB_UUID
```

Use **Refresh status** to see the persisted state: Pending, Processing, Ready, or Failed. The worker takes one lease per execution. The UI can cancel pending or processing work. The worker checks the lease during processing and before commit, and aborts upstream work when a heartbeat detects cancellation. A crashed worker's lease expires after three minutes. Cancel and retry if the page still shows Processing. Re-indexing replaces vectors transactionally. Unchanged normalized text, source presentation, chunk settings, and embedding model can reuse prior vectors. Retry and Re-index create new jobs and require another targeted command.

Deleting a source removes its documents and vectors transactionally. An authorized delete attempts Storage removal and leaves a durable retry entry. Cascading deletes also queue Storage cleanup. After one minute, operators can process up to 20 queued objects without enabling embeddings:

```bash
npm run knowledge:ingest -w @blue-lines/backend -- --cleanup
```

## Limits and retrieval

- Website requests use exact-host HTTPS with public IPv4 DNS answers pinned to the TLS connection. Each redirect is revalidated, with a maximum of three redirects per request. Private, link-local, shared address space and metadata addresses are rejected. IPv6, alternate ports, credentials, URL queries and sensitive paths are unsupported. As a second layer, restrict worker egress to public HTTPS and the required Supabase/OpenAI services.
- The crawler identifies itself, checks robots.txt, respects declared restrictions and crawl delay, rejects no-index/no-follow/no-AI responses, and never sends credentials or cookies. It fetches at most four sitemap files and a configurable 1–12 page attempts per job. DNS, response times, response bytes, and processing time are bounded. Only HTML pages and uncompressed XML sitemaps are supported. Site owners should disallow custom restricted paths in robots.txt.
- Uploads are limited to 2 MB of validated PDF or UTF-8 text. Extracted text is capped per document. There are at most 48 chunks per job and eight inputs per embedding request. Chunk size and overlap are configurable. Hashes deduplicate equal text within a job. Retrieval also deduplicates matching passages.
- Both indexing and query embeddings reserve against the project and per-chatbot daily token budgets using the shared atomic lock and ledger. Indexing and query embeddings reserve for one SDK attempt. RAG context is reserved before generation and settles with its parent chat turn. The database caps embedding reservations at 12 per chatbot per rolling minute. Provider-reported usage and estimated cost are recorded separately when available.
- Set `KNOWLEDGE_RAG_ENABLED=true` only with approved private chat. It performs exact cosine ranking on the authorized organization, website, chatbot and model before applying `KNOWLEDGE_MIN_SIMILARITY` (default 0.72). It uses up to three bounded passages. Crawled sources whose registered website URL changed are excluded until re-indexed. The database never returns direct vectors or passages to browsers.
- Reference text is sent to the model as untrusted data, separate from instructions. Citation titles and safe HTTPS links are derived from the matched records and saved with the assistant message. They identify retrieved evidence. Live model evaluation is still needed to confirm factual grounding. If no evidence meets the threshold, the engine offers human assistance without invoking the chat model.

## Internal API

Base path `/api/organizations/:organizationId/websites/:websiteId/knowledge`. Requires a verified Supabase bearer token and owner or administrator membership for that organization.

| Method and suffix | Purpose |
| --- | --- |
| GET `/` | List source metadata and configured capabilities |
| GET `/chatbots` | List chatbots on the website |
| GET `/:sourceId` | Read editable source fields |
| POST `/` | Add manual, FAQ, URL or sitemap content |
| POST `/files?title=…&bot=…` | Upload raw PDF or UTF-8 TXT with its content type |
| PATCH `/:sourceId` | Change metadata or text within the same source type |
| DELETE `/:sourceId` | Remove the source, cascade vectors, and queue file cleanup |
| POST `/:sourceId/jobs` | Queue a single ingestion job |
| POST `/:sourceId/cancel` | Cancel that source's current job |

JSON source writes use `title`, `bot` (UUID), and `type`. Manual and FAQ entries add `text` (up to 5,000 characters). URL and sitemap entries add `location` and `permission: true`. To replace a file, create a new attachment and delete the old source. Retrieval has no external API and runs as part of the private chat flow.

References: [OpenAI embedding dimensions](https://developers.openai.com/api/docs/guides/embeddings) and [Node HTTPS transport](https://nodejs.org/api/https.html).

## Ingestion diagnostics

The worker prints a stage, an error code, and a suggested next step. When available it also prints a recognized upstream code or HTTP status. The output excludes environment values, URLs, raw responses, credentials, and source text.

| Example | Action |
| --- | --- |
| `environment/ENV_INVALID` | Review the listed fields in the backend environment. Remove or comment out unused blank optional variables. |
| `job-claim/JOB_NOT_FOUND` or `JOB_NOT_PENDING` | Refresh the source and inspect its current job. Wait for an active worker or queue a new job as appropriate. |
| `job-lease/JOB_LEASE_LOST` | Check whether another run, a cancellation, or expiration changed the lease. |
| `database-dimensions/RPC_SCHEMA` or `DATABASE_DIMENSIONS` | Check the development migration and the 1536-dimensional vector column. |
| `crawl/DNS_FAILED`, `TLS_FAILED`, or `CRAWL_ROBOTS_DENIED` | Inspect the worker’s network or ask the site owner to verify the crawl policy. |
| `quota/QUOTA_CHATBOT_BUDGET`, `QUOTA_PROJECT_BUDGET`, or `QUOTA_BOTH_BUDGETS` | Compare the printed `requested_tokens` with the indicated UTC-day budget using the queries below. |
| `quota/QUOTA_EMBEDDING_RATE` | The chatbot already has 12 embedding reservations in the rolling minute. |
| `quota/QUOTA_DENIED` | The database returned the legacy or an unrecognized quota reason. Compare both budgets and the embedding rate window. |
| `quota/RPC_SCHEMA upstream=42702` | Check that the development database has the quota reservation migration. Older workers displayed this error as `quota/RPC_UNAVAILABLE http=400`. |
| `embed/OPENAI_QUOTA`, `OPENAI_RATE_LIMIT`, or `EMBEDDING_DIMENSIONS` | Verify provider billing, rate limits, or model compatibility as indicated. |
| `persist/INDEX_PERSISTENCE` | Check the job status and development database before rerunning. A request failure can leave the outcome uncertain. |

The ingestion command makes one SDK attempt per embedding batch. Failed or uncertain calls can leave a reservation charged. Warnings about usage finalization or job-status writes do not replace the primary error. A failed job-status write can leave a lease active until it expires.

### Quota reservation checks

The worker sends `tenant`, `site`, `actor`, `bot`, `thread`, `job`, and `run` as UUIDs to `public.knowledge_reserve`. For ingestion, `thread` is null and `job` and `run` identify the claimed job and lease. The other arguments are `amount` and `project_limit` as integers, and `mode` as the text value `embedding`. The original lease query used `a.actor=actor`, which PostgreSQL resolves as an ambiguous column reference (`42702`) because `actor` also names a job column. The follow-up migration qualifies the function parameter and keeps the original grants and atomic reservations.

The worker passes the project budget from `OPENAI_DAILY_TOKEN_BUDGET`. PostgreSQL does not store this setting. The chatbot’s effective ingestion budget comes from `chatbots.configuration.internalChat.dailyTokens`. The builder defaults to 100,000 tokens for new chatbots, and saved settings determine the actual limit. `OPENAI_MAX_OUTPUT_TOKENS` applies to chat generation.

An embedding hold is the sum of UTF-8 input bytes plus 32 per chunk, multiplied by the allowed number of SDK attempts. With eight full 1,000-character ASCII chunks, the ingestion hold is 8,256 tokens, down from 16,512. Eight full chunks of four-byte characters would reserve 32,256 tokens, down from 64,512. Short chunks can reduce the hold. Chunk overlap increases repeated text across chunks. These amounts are admission estimates. Provider usage is recorded separately.

Starting with migration `202612010003`, both budgets use verified settled usage when available and retain full estimates for pending or unknown usage. Pending holds carry over midnight. A failed reservation inserts no hold. Budget admission compares `accounted + requested_tokens` to each cap and rejects only when the sum is greater than the cap. If both daily caps allow the request, the database checks the 12-per-minute embedding cap.

Run the following with an authorized SQL connection to the designated development database. Substitute the failed `JOB_UUID` and enter the project budget from the worker’s environment. Set `requested_tokens` to the amount logged for the denied batch. Leave it null to see the available balances without comparing a specific request. For a historical check, replace `now()` in `inputs` with the UTC time of the failed RPC. Reservation status is the status currently stored in the ledger, so a historical pending-versus-finalized split may differ from its state at failure time.

```sql
begin read only;

select pg_get_function_arguments(p.oid) as arguments,
       pg_get_function_result(p.oid) as result_type,
       p.prosecdef as security_definer,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_can_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_can_execute,
       position('a.actor=knowledge_reserve.actor' in p.prosrc) > 0 as actor_parameter_qualified
from pg_proc p
where p.oid = to_regprocedure('public.knowledge_reserve(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,integer,text)');

with inputs as (
    select 'JOB_UUID'::uuid as job_id,
           100000::bigint as project_daily_token_budget,
           null::bigint as requested_tokens,
           now() as checked_at
), bounds as (
    select *, date_trunc('day', checked_at, 'UTC') as utc_day_start from inputs
), quota as (
    select j.state as job_state, s.status as source_status, s.job_id = j.id as is_current_job,
           j.state = 'processing' and coalesce(j.expires_at > q.checked_at, false) as lease_active,
           j.expires_at as lease_expires_at, b.status as chatbot_status,
           (b.configuration->'internalChat'->>'dailyTokens')::bigint as chatbot_daily_token_budget,
           q.project_daily_token_budget, q.requested_tokens, q.checked_at, q.utc_day_start,
           totals.*, reported.*
    from bounds q
    join private.knowledge_jobs j on j.id = q.job_id
    join public.knowledge_sources s
      on (s.id, s.organization_id, s.website_id) = (j.source_id, j.organization_id, j.website_id)
    join public.chatbots b
      on (b.id, b.organization_id, b.website_id) = (s.chatbot_id, j.organization_id, j.website_id)
    cross join lateral (
        select coalesce(sum(coalesce(t.actual_tokens,t.reserved_tokens)) filter (
                   where t.created_at >= q.utc_day_start or t.status = 'pending'), 0) as project_admission_charge,
               coalesce(sum(coalesce(t.actual_tokens,t.reserved_tokens)) filter (
                   where (t.created_at >= q.utc_day_start or t.status = 'pending')
                   and t.chatbot_id = b.id), 0) as chatbot_admission_charge,
               coalesce(sum(t.reserved_tokens) filter (where t.status = 'pending'), 0) as project_pending_holds,
               coalesce(sum(t.reserved_tokens) filter (
                   where t.status = 'pending' and t.chatbot_id = b.id), 0) as chatbot_pending_holds,
               count(*) filter (where t.created_at > q.checked_at - interval '1 minute'
                   and t.chatbot_id = b.id and t.operation = 'embedding') as chatbot_embedding_holds_last_minute
        from private.chat_test_turns t
        where (t.created_at >= least(q.utc_day_start, q.checked_at - interval '1 minute') or t.status = 'pending')
          and t.created_at <= q.checked_at
    ) totals
    cross join lateral (
        select coalesce(sum(u.quantity), 0) as project_recorded_usage_tokens,
               coalesce(sum(u.quantity) filter (where u.organization_id = j.organization_id
                   and u.metadata->>'chatbotId' = b.id::text), 0) as chatbot_recorded_usage_tokens
        from public.usage_logs u
        where u.event_type in ('internal_chat', 'internal_embedding', 'development_widget')
          and u.created_at between q.utc_day_start and q.checked_at
    ) reported
)
select quota.*,
       project_admission_charge - project_pending_holds as project_finalized_charge,
       chatbot_admission_charge - chatbot_pending_holds as chatbot_finalized_charge,
       greatest(0, project_daily_token_budget - project_admission_charge) as project_remaining_tokens,
       case when chatbot_daily_token_budget is not null then
           greatest(0, chatbot_daily_token_budget - chatbot_admission_charge)
       end as chatbot_remaining_tokens,
       project_admission_charge + requested_tokens > project_daily_token_budget as exceeds_project_budget,
       chatbot_admission_charge + requested_tokens > chatbot_daily_token_budget as exceeds_chatbot_budget,
       chatbot_embedding_holds_last_minute >= 12 as embedding_rate_window_full
from quota;

rollback;
```

The expected grants are `true` for `service_role` and `false` for `authenticated` and `anon`. Usage totals show recorded provider consumption, which can be incomplete after timeouts or missing finalization. The admission charge already includes settled usage and should be used to compare the batch against the available budget.

For local verification, apply the migration to a running disposable Supabase stack with `supabase migration up --local`, then run `npm run test:db` with that stack’s `TEST_DATABASE_URL` set privately. The database fixtures roll back and make no OpenAI calls.

After the migration and checks pass, refresh the source in **Knowledge Base**. The rejected reservation created no hold and the worker requested no embeddings for that batch. If the source is still Processing, let the active worker exit or cancel the job in the dashboard. Once the source shows Failed, select **Retry** and use the new job UUID in the [single-job command](#queue-and-operate-a-job). Run that command only on the approved development worker with the existing budget.
