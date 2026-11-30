# Phase 4 knowledge base

The Knowledge Base page manages manual business facts, FAQs, public website URLs and sitemaps, and private PDF or TXT files. Every source is assigned to one chatbot on the selected website. Website and organization records stay in the existing workspace. Phase 4 adds no public endpoints and schedules no jobs automatically.

## Private development setup

1. Use a designated disposable Supabase development project. Apply migrations through `202611280002_private_knowledge.sql` on that project only. Run `npm run test:db` with its disposable `TEST_DATABASE_URL` before enabling live work. Prior Phase 1 and Phase 3 live security and browser checks also remain open.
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
- Both indexing and query embeddings reserve against the Phase 3 project and per-chatbot token budgets using its atomic lock and ledger. Embedding calls have a separate rate cap. The reserve includes a possible retry, and RAG context is reserved before generation. Actual embedding token counts and estimated cost are recorded when available. Reservations are admission controls and do not guarantee a provider billing ceiling.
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
| `quota/QUOTA_DENIED` | Check the local chatbot and project budget and rate window before queueing another job. |
| `embed/OPENAI_QUOTA`, `OPENAI_RATE_LIMIT`, or `EMBEDDING_DIMENSIONS` | Verify provider billing, rate limits, or model compatibility as indicated. |
| `persist/INDEX_PERSISTENCE` | Check the job status and development database before rerunning. A request failure can leave the outcome uncertain. |

The ingestion command makes one SDK attempt per embedding batch. Failed or uncertain calls can leave a reservation charged. Warnings about usage finalization or job-status writes do not replace the primary error. A failed job-status write can leave a lease active until it expires.
