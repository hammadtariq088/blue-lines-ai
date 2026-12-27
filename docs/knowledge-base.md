# Phase 4 knowledge base

The Knowledge Base page manages manual business facts, FAQs, public website URLs and sitemaps, and private PDF or TXT files. Every source is assigned to one chatbot on the selected website. Website and organization records stay in the existing workspace. Phase 4 adds no public endpoints and schedules no jobs automatically.

## Private development setup

1. Use a designated disposable Supabase development project. Apply the repository migrations, including `202612270001_independent_ai_quotas.sql`, on that project only. Run `npm run test:db` with its disposable `TEST_DATABASE_URL` before enabling live work. Prior Phase 1 and Phase 3 live security and browser checks also remain open.
2. Set `KNOWLEDGE_ENABLED=true` and use that project's backend-only `SUPABASE_CHAT_RPC_SERVICE_KEY`. The API binds to loopback. Keep the dashboard and API private. Source management checks the caller's verified membership, site and source. SQL rechecks the caller for privileged state transitions. The browser cannot access the knowledge Storage bucket, raw documents, vectors, or worker RPCs.
3. To index, first configure and approve the [development quota policy](ai-quota.md). Configure an OpenAI Embeddings model that accepts an explicit dimension of 1536 and set its current input price in `OPENAI_EMBEDDING_USD_PER_MILLION`. The worker verifies the database column type modifier and validates the dimensions and values returned by the SDK. Changing the model excludes prior vectors from retrieval until re-indexed. Setting `KNOWLEDGE_INGESTION_ENABLED=true` permits queueing and explicit workers.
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
- Indexing uses the knowledge allowance. Query embeddings use the chat allowance. Both count toward monthly spending. Indexing and query embeddings reserve for one SDK attempt. RAG context is reserved before generation and settles with its parent chat turn. The database caps embedding reservations at 12 per chatbot per rolling minute. Provider-reported usage and estimated cost are recorded separately when available.
- Set `KNOWLEDGE_RAG_ENABLED=true` only with approved private chat. Both ranking methods use the exact organization, website, chatbot, source selection and embedding model. Private tests use the saved draft. The development widget uses the published selection. Crawled sources whose registered website URL changed are ineligible until re-indexed.
- The model receives up to three distinct passages as untrusted reference text and is instructed to support business claims with those passages. With zero eligible matches, the engine offers the configured handoff without invoking the chat model. Private chat saves one citation per passage and groups the displayed citations by document while keeping the original reference numbers. Historical citations use title and URL for grouping.

### Hybrid ranking

Each eligible chunk gets a semantic score of `1 - cosine_distance` and a PostgreSQL full-text score from `ts_rank_cd` with normalization flag 32. The English text-search configuration applies stemming and stop-word removal. Keyword matching uses only the current question or its fixed service-overview phrasing. It drops the site name and common conversational filler to reduce incidental matches.

A chunk is eligible for the answer when its semantic score meets `KNOWLEDGE_MIN_SIMILARITY` or it matches at least two distinct keyword terms and at least 75% of the remaining query terms. The semantic cutoff is the configured value (default 0.72). Weighted reciprocal rank fusion orders the eligible passages:

```text
combined = 0.60 / (10 + semantic_rank) + 0.40 * keyword_coverage / (10 + keyword_rank)
```

The semantic term contributes only above or at the configured cutoff. The keyword term contributes when a candidate matches at least one keyword. Keyword rank orders by distinct terms matched, then full-text score. The database deduplicates identical passage text and breaks remaining ties by semantic score and chunk ID. Full-text vectors are computed within the scoped query from existing chunk text. Installing the migration uses the existing PDFs and embeddings in place.

For recognized short or referential follow-ups, semantic search can use one previous visitor topic, capped at 320 characters, from the last six conversation records. Topic selection skips assistant text, standalone social turns and dependent follow-ups. A greeting before a factual question is trimmed for search. This reuses the normal query embedding request and quota reservation. Past turns help resolve references in the current question. The current retrieved passages supply the factual evidence.

## Private retrieval diagnostics

In **Chatbots**, choose the website and chatbot, save the draft, and open **AI test → Retrieval diagnostics**. **Refresh corpus** is read-only and uses zero OpenAI tokens. It checks the saved draft and shows the effective model and threshold, database vector dimensions, and per-source document, chunk and embedding counts. A Ready PDF still needs to be assigned to that chatbot on that website, selected in the saved draft, and indexed with the configured model. Legacy chatbot configurations use their assigned sources.

For PDFs, compare the indexed character count and suspect chunk count with the expected amount of readable text. A suspect chunk contains a replacement character or has no letters or numbers. The character count includes chunk overlap and the extractor caps how much text it reads. To verify a suspected extraction problem, inspect an authorized local copy using the same page bounds and UTF-8 output as the worker:

```bash
pdftotext -f 1 -l 50 -enc UTF-8 "/path/to/approved.pdf" -
```

Inspect the output privately for complete sentences, the services section, and the reading order. The worker relies on the PDF text layer. A scan with no searchable text needs a searchable copy or an approved text source. Refreshing diagnostics and saving a draft selection leave the existing index intact.

A scored private test shows the highest eligible cosine score, semantic cutoff, total matches, keyword-only count, and whether a previous visitor topic informed the embedding. Candidate rows show semantic, full-text and combined scores with the admission outcome. The threshold comparison reports up to three **semantic-only** matches for the same embedding at 0.55, 0.65, 0.72, 0.80, and the configured cutoff. The private dashboard displays score and source metadata. Passages and vectors stay server-side.

### Evaluating retrieval relevance

Use approved examples with expected source passages. Include “What services does Blue Lines Tech offer?”, a paraphrase such as “Which services can I hire Blue Lines Tech for?”, and questions absent from the PDF, such as “What’s my current order status?” Judge relevance against the authorized PDF. Counts alone measure what would pass a cutoff. A useful cutoff should retain relevant evidence for the supported questions while rejecting unrelated candidates.

The rollback fixture uses labeled PDF excerpts and synthetic query vectors:

| Question | Semantic cutoff | Observed fixture result |
| --- | --- | --- |
| What services does Blue Lines Tech offer? | 0.72 | Keyword evidence rescued the services passage at approximately 0.60 cosine. |
| What kind of work can you take on? | 0.72 | The services passage matched semantically at approximately 0.80 cosine. |
| Core Web Vitals? | 0.72 | Keyword evidence found the performance passage. |
| Tell me about page speed audits | 0.55 | Fusion ranked the performance passage first over a semantic-only services match. Both passages kept their individual references. |
| Does Blue Lines Tech offer chess lessons? | 0.35 | One incidental word failed the keyword requirement and no passage reached the semantic cutoff. |
| How much does it cost? after a page speed audit question | 0.72 | The simulated contextual embedding retrieved the pricing guidance. The bare embedding yielded zero passages. |

For offline evaluation on a disposable database, a trusted SQL administrator can call `public.knowledge_hybrid_search` with a previously obtained same-model query embedding, the current keyword question and an open test thread owned by the supplied actor. Project the `report` field to inspect scores and admission. The application keeps query embeddings transient. The fixture results describe the test PDF excerpts and vectors only.

### Investigating a saved message with no reply

The initial reservation transaction inserts the user message. A completed finalization inserts the assistant message. Failed, cancelled or timed-out turns can leave a user message with no assistant reply. If streaming succeeded and the transcript reload failed, reload the transcript before retrying. For an older unanswered message, a trusted SQL administrator can compare message and ledger timestamps for that private conversation. Substitute the scoped IDs using the database client's parameter binding:

```sql
select m.created_at, m.role
from public.messages m
where m.organization_id = $1 and m.conversation_id = $2
order by m.created_at, m.id;

select t.created_at, t.status, t.actual_tokens
from private.chat_test_turns t
where t.organization_id = $1 and t.conversation_id = $2
  and t.chatbot_id = $3 and t.operation = 'chat'
order by t.created_at, t.id;
```

Historical messages and ledger rows have no per-message foreign key. Timestamps help correlate attempts with the transcript, and the stored status usually gives the most specific recorded outcome.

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
| `quota/QUOTA_CHATBOT_BUDGET` | Compare the printed `requested_tokens` with the indicated UTC-day budget using the queries below. |
| `quota/QUOTA_EMBEDDING_RATE` | The chatbot already has 12 embedding reservations in the rolling minute. |
| `quota/QUOTA_DENIED` | Review the job message for spending limits, missing policy or other denials. |
| `quota/RPC_SCHEMA upstream=42702` | Check that the development database has the quota reservation migration. Older workers displayed this error as `quota/RPC_UNAVAILABLE http=400`. |
| `embed/OPENAI_QUOTA`, `OPENAI_RATE_LIMIT`, or `EMBEDDING_DIMENSIONS` | Verify provider billing, rate limits, or model compatibility as indicated. |
| `persist/INDEX_PERSISTENCE` | Check the job status and development database before rerunning. A request failure can leave the outcome uncertain. |

The ingestion command makes one SDK attempt per embedding batch. Failed or uncertain calls can leave a reservation charged. Warnings about usage finalization or job-status writes do not replace the primary error. A failed job-status write can leave a lease active until it expires.

### Quota reservation checks

The leased worker uses `knowledge_reserve_batch` with the tenant, website, actor, bot, job, run and batch ordinal. A replay cannot reserve the same batch twice. Each embedding hold covers UTF-8 input bytes plus 32 per chunk for one attempt. Eight 1,000-character ASCII chunks reserve 8,256 tokens. Verified usage replaces this estimate.

Check the knowledge allowance in the chatbot builder and the monthly spending section in Analytics. For a denied batch, compare the requested amount with the remaining tokens and inspect the [ledger and recovery instructions](ai-quota.md). Once the limit permits the batch, retry the failed job using a new job ID. A denied batch makes no provider call.
