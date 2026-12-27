# Deploy Blue Lines AI on Vercel and Render

The dashboard runs on Vercel, the Express API and the knowledge worker run as separate Render services, and Supabase provides Auth, Postgres, Storage and pgvector. Apply changes to a disposable staging project first. Keep automatic production deploys off until the rollout is approved.

## Render web service

| Setting | Value |
| --- | --- |
| Runtime | Node |
| Root Directory | Repository root (leave blank) |
| Node version | `24.23.0` |
| Build Command | `npm ci --include=dev && npm run build -w @blue-lines/backend && npm run build -w @blue-lines/widget` |
| Start Command | `cd apps/backend && exec node dist/server.js` |
| Health Check Path | `/ready` |
| Maximum shutdown delay | 50 seconds (Render `maxShutdownDelaySeconds`) |

The production API binds to `0.0.0.0:$PORT`. The development server binds to `127.0.0.1`. `GET /health` checks process liveness. `GET /ready` verifies that PostgREST can reach the installed production schema with the public key. When a privileged chat runtime is active, it also checks the server-side RPC key. Probes use short timeouts and cache the result for five seconds. They use neither the chat nor the embeddings endpoint. [Render web services](https://render.com/docs/web-services) · [Health checks](https://render.com/docs/health-checks) · [Shutdown behavior](https://render.com/docs/deploys)

Copy the values in [render.env.example](../apps/backend/render.env.example) into Render's Environment settings. Replace the project ref, public key and dashboard origin. Use the value Render assigns for `PORT` or set it to `10000`. Set `NODE_ENV=production` and `NODE_VERSION=24.23.0`. Keep the following legacy switches at `false` to resolve the reported startup error.

```dotenv
INTERNAL_CHAT_ENABLED=false
OPENAI_LIVE_TEST_APPROVED=false
KNOWLEDGE_ENABLED=false
KNOWLEDGE_INGESTION_ENABLED=false
KNOWLEDGE_CRAWL_ENABLED=false
KNOWLEDGE_RAG_ENABLED=false
WIDGET_DEV_ENABLED=false
WIDGET_DEV_LIVE=false
```

Remove development-only keys and origins from Render. Set `CORS_ORIGINS` to the exact dashboard HTTPS origin, such as `https://dashboard.example.com`. Use a comma-separated list for multiple explicitly approved deployments. Preview deployments should use a staging API and a separate staging Supabase project.

Keep `RENDER_TRUST_PROXY_HOPS=0` until you verify the ingress. At zero, requests from the same proxy share rate limits. For staging, confirm the right-to-left proxy chain and the correct client address from two external networks. Verify that adding a caller-supplied `X-Forwarded-For` entry leaves the request in the same rate-limit bucket. Set `RENDER_TRUST_PROXY_HOPS=1` only when the application is one trusted hop from the real client address on every route to the service. Use the verified hop count for other ingress layouts, and restrict alternate access paths before trusting forwarding headers. The Express rate limit is per instance. Visitor creation, message caps, and token reservations also have shared Postgres limits. [Render client IP and edge protection](https://render.com/articles/how-render-handles-ddos-attacks)

## Vercel dashboard

Use the Next.js preset and set Root Directory to `apps/dashboard`. Enable **Include source files outside of the Root Directory** so Vercel can resolve the root lockfile and `packages/shared`. Select Node.js 24.x. Use `npm ci --include=dev` as Install Command and `npm run build` as Build Command from the configured project directory. Leave the output directory at the Next.js default. Vercel starts the built application. The local production equivalent from the repo root is `npm run start -w @blue-lines/dashboard`. [Vercel monorepos](https://vercel.com/docs/monorepos) · [Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)

Set the three variables in [vercel.env.example](../apps/dashboard/vercel.env.example). `NEXT_PUBLIC_API_URL` is the Render HTTPS origin. Use the same Supabase project and browser-safe publishable or anon key as the API. Set Supabase Auth's **Site URL** to the dashboard origin and add the exact `https://DASHBOARD_HOST/auth/callback` redirect. Rebuild after changing a `NEXT_PUBLIC_*` value. Keep the Supabase secret or service-role key, widget key and OpenAI key in Render's server-side settings.

## Supabase migrations

Review the deployed migration history and snapshot the database before the approved migration window. Apply [202612100001_knowledge_worker.sql](../supabase/migrations/202612100001_knowledge_worker.sql) after the production runtime migration. It adds caller-scoped queueing and progress, the worker lease and retry operations, and atomic batch reservations. The migration starts with automatic queueing disabled and leaves existing jobs manual-only. On a fresh Supabase project, apply every file in [supabase/migrations](../supabase/migrations) in timestamp order. Preserve deployed migration history and existing business records. Keep seeds and regression fixtures out of production.

First verify with a disposable Supabase stack from the repository root using `supabase start`, `supabase db reset --local --no-seed`, and `TEST_DATABASE_URL=<disposable-connection-string> npm run test:db`. Before the approved hosted migration, use `supabase migration list` and `supabase db push --dry-run` against the explicitly confirmed project. Have the release operator apply the reviewed migrations separately. Leave Render's pre-deploy migration hook empty.

## Feature activation checklist

1. Start with every `PRODUCTION_*_ENABLED` flag set to `false`. Verify `/health` and `/ready` return 200, an unauthenticated request to `/api/organizations` returns 401, and the widget routes are absent. Verify dashboard sign-in, exact CORS and denial between tenants.
2. Set `PRODUCTION_CHATBOT_MANAGEMENT_ENABLED=true` to enable the authenticated builder. Set `PRODUCTION_KNOWLEDGE_ENABLED=true` to manage sources and upload attachments. Neither operation requires an OpenAI key. Test attachment upload in staging, including rejection for a user from a different organization.
3. Set `PRODUCTION_CHAT_TESTING_ENABLED=true` to enable authenticated, owner/admin-only conversations against saved chatbot drafts. Configure `SUPABASE_PRODUCTION_RPC_KEY`, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_MAX_OUTPUT_TOKENS=512`, `OPENAI_INPUT_USD_PER_MILLION`, and `OPENAI_OUTPUT_USD_PER_MILLION`. Use an approved Responses API model and its current standard token prices in USD per million. Tune the output limit and budget under the approved spend policy. [OpenAI pricing](https://developers.openai.com/api/docs/pricing)
4. Follow the knowledge worker rollout below to enable queueing and processing. Keep the embedding model and pricing consistent across every runtime that uses OpenAI. Reindex selected sources before switching models. [Embedding model pricing](https://developers.openai.com/api/docs/models/text-embedding-3-small)
5. Set `PRODUCTION_HYBRID_RAG_ENABLED=true` with knowledge management and at least one chat runtime. Supply the embedding model and rate and start with `KNOWLEDGE_MIN_SIMILARITY=0.72`. Without hybrid retrieval, the private test route replies to supported greetings and gives a fallback for questions that need knowledge.
6. For public launch, choose the Ready sources assigned to the chatbot, add the exact approved hostnames in **Chatbots → Deployment**, save and publish. Populate `PRODUCTION_WIDGET_ORIGINS` with the corresponding exact HTTPS origins, without paths, wildcards or custom ports. Generate `PRODUCTION_WIDGET_SIGNING_KEY` using `openssl rand -hex 32` and set `PRODUCTION_WIDGET_ENABLED=true` alongside hybrid retrieval and the chat and embedding settings above. Set `WIDGET_ASSET_DIR=../widget/dist` if overriding the default. The live runtime checks the published chatbot and configured host on session creation. Republishing or disabling a chatbot invalidates its earlier sessions. Signed visitor tokens expire after 15 minutes and are bound to the exact origin, tenant, website, chatbot and session.
7. Confirm that unapproved origins and unpublished chatbots fail, a visitor token cannot read dashboard routes, and two visitors get independent histories. Check the versioned asset for the approved origin's CORS header and the pinned digest. Exercise SSE using a greeting, which uses a local reply. Inspect that the request gets `text/event-stream` and receives `ready`, `delta` and `done` events. Run paid staging calls only under separate approval.

Authenticated management and attachment writes use the verified caller's Supabase JWT and tenant checks. The production switches gate the Express routes. After migration, Supabase continues to enforce its own authenticated RPC and Storage grants. The server-only RPC key powers trusted reservation, retrieval, settlement, visitor and worker operations where the browser must never control the budget or usage report. Dashboard and visitor chat use the same quota ledger. The public runtime selects published knowledge exclusively. Allowed origins constrain browsers and do not prove a visitor's identity. The database rate limits and budget also apply to requests from non-browser clients. Schedule `select public.widget_prune();` with trusted SQL administration after reviewing the visitor retention policy.

## Render knowledge worker

The Express API writes an approved queue entry using the administrator's Supabase session. The background worker claims jobs through service-only RPCs. It binds no HTTP port. The [Render Blueprint](../render.yaml) defines only the worker, so the existing Render API and its start command stay separate. Render provisions a billable service when you apply the Blueprint. Review the service and region before applying it. Automatic deploys and processing start disabled. The Blueprint declares disabled flag values, so account for those values on future Blueprint syncs. [Render Blueprint reference](https://render.com/docs/blueprint-spec) · [Render service types](https://render.com/docs/service-types)

| Setting | Value |
| --- | --- |
| Service | Background Worker, Docker runtime |
| Root directory and Docker context | Repository root |
| Build | Render builds `./Dockerfile` with context `.`. The local equivalent is `docker build --file Dockerfile --tag blue-lines-knowledge-worker .` |
| Build commands in Dockerfile | `npm ci --include=dev` then `npm run build -w @blue-lines/backend && npm run build -w @blue-lines/widget` |
| Docker Command | `node dist/knowledge-worker.js` from `/app/apps/backend` |
| Shutdown delay | 50 seconds |
| Instance count | Start with one instance |

The Dockerfile pins Node.js, installs `poppler-utils` and `util-linux`, and runs the worker as an unprivileged user. The image build and worker startup both invoke Poppler under `prlimit`. The second command below verifies the toolchain without connecting to Supabase or OpenAI.

```bash
docker build --file Dockerfile --tag blue-lines-knowledge-worker .
docker run --rm blue-lines-knowledge-worker /usr/bin/prlimit --as=201326592 --cpu=5 -- /usr/bin/pdftotext -v
```

### Worker environment

| Variable | Required value |
| --- | --- |
| `NODE_ENV` | `production` |
| `PRODUCTION_KNOWLEDGE_WORKER_ENABLED` | `true` after approval |
| `PRODUCTION_KNOWLEDGE_ENABLED`, `PRODUCTION_INGESTION_ENABLED` | `true` after approval |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | HTTPS project URL and its publishable or anon key |
| `SUPABASE_PRODUCTION_RPC_KEY` | Server-only Supabase secret or service-role key from the same project |
| `CORS_ORIGINS` | Exact dashboard HTTPS origin, required by shared environment validation |
| `OPENAI_API_KEY` | Approved server-only OpenAI project key |
| `OPENAI_EMBEDDING_MODEL` | Approved model supporting 1536 dimensions, for example `text-embedding-3-small` |
| `OPENAI_EMBEDDING_USD_PER_MILLION` | The approved model's USD rate per million tokens |
| Supabase AI policy | Follow the [quota deployment steps](ai-quota.md) to configure pricing, independent defaults and the monthly emergency cap before enabling AI. |
| `PRODUCTION_CRAWL_ENABLED`, `KNOWLEDGE_CRAWL_CONTACT` | Set the flag to `true` and supply the operator's contact email only for approved crawling |

Set the dashboard URL and project settings in Render, and store the Supabase secret and OpenAI key in server-only environment settings. On the API web service, queueing itself requires `PRODUCTION_KNOWLEDGE_ENABLED=true` and `PRODUCTION_INGESTION_ENABLED=true`. Set `PRODUCTION_CRAWL_ENABLED=true` and the contact there as well to expose website queueing. Chat and retrieval keep their own feature and credential requirements.

| Optional worker variable | Default | Range or behavior |
| --- | --- | --- |
| `KNOWLEDGE_WORKER_POLL_MS` | `5000` | 1000–60000 ms between idle or failed polls |
| `KNOWLEDGE_WORKER_CONCURRENCY` | `1` | 1–8. Use the same value for every worker, cron and manual CLI sharing the database. PostgreSQL enforces the active lease count at claim time. |
| `KNOWLEDGE_WORKER_LEASE_SECONDS` | `60` | 15–180 seconds |
| `KNOWLEDGE_WORKER_HEARTBEAT_MS` | `5000` | 1000–30000 ms and at most one third of the lease |
| `KNOWLEDGE_WORKER_MAX_ATTEMPTS` | `3` | 1–5, including the initial attempt. The first claim records the job's limit. |
| `KNOWLEDGE_WORKER_DRAIN_LIMIT` | `4` | 1–20 claim attempts per scheduled run |
| `KNOWLEDGE_CRAWL_MAX_PAGES` | `4` | 1–12 pages under the existing crawl rules |
| `KNOWLEDGE_CHUNK_SIZE`, `KNOWLEDGE_CHUNK_OVERLAP` | `1000`, `120` | Set consistently across worker modes |
| `KNOWLEDGE_PDFTOTEXT` | `/usr/bin/pdftotext` | Absolute executable path |

### Activate queueing

1. Apply the approved migration in Supabase, then deploy the API and dashboard in that order with ingestion disabled. Deploy the worker with its gate off.
2. After the rollout is authorized, run the following with trusted SQL administration on the confirmed project. Use `crawl_enabled=false` for an attachments and text-only rollout. This gate also applies to direct authenticated Supabase RPC calls.

   ```sql
   update private.knowledge_queue_settings
   set enabled=true, crawl_enabled=true
   where singleton;
   ```

3. Enable the corresponding feature flags on the API and worker. Check the worker logs for its startup or configuration diagnostic. The worker checks Poppler and vector dimensions at startup. Verify worker startup and idle polling in staging. Queue a new staging source for a live end-to-end check after separate spend approval.
4. Open **Knowledge Base**. An organization owner or administrator queues a source and confirms crawl permission for a URL or sitemap. The dashboard refreshes active jobs every four seconds and shows the current stage, timing, and measured counts. A crawl job remains queued when the worker's crawl gate is off. Check the API, database and worker crawl flags together.

Jobs queued before the migration, including `40df835f-10f0-46cf-a209-3d7159793082`, remain manual-only. After explicit approval, the operator can run that exact UUID through the manual CLI, or an administrator can cancel it and queue a fresh approved job in the dashboard. That fresh job becomes eligible for automatic processing.

The worker uses a two-minute attempt deadline. It renews leases and checks scope while it runs. After a transient pre-embedding failure or lease expiry, retries become available after 30, 60, 120 and 240 seconds as applicable. Once any embedding hold exists, automatic retries stop to avoid replaying a request after an ambiguous outcome. Verified usage settles against that hold and unknown usage keeps its conservative charge. Review the usage ledger before queueing a fresh job in that case. Cancellation fences future reservations and publication. Work already sent to OpenAI can still incur usage. The task atomically replaces the index after extraction and embedding, and unchanged indexed sources can reuse vectors. Website requests retain the same-host HTTPS, DNS pinning, robots and crawl limits.

### Scheduled alternative

For a small queue, use a Render Docker Cron Job with the same Dockerfile and environment and Docker Command `node dist/knowledge-worker.js --once`. For example, use schedule `*/10 * * * *` in UTC. Each run drains the available queue up to its configured limit and exits. The next run picks up eligible retries and remaining jobs. Run either the continuous worker or the cron service for routine processing. Render bills cron compute by active runtime and documents a monthly minimum. [Render Cron Jobs](https://render.com/docs/cronjobs)

### Manual fallback

With the worker environment loaded, run the following from the repository root using the approved job UUID. The manual command works with the automatic worker flag off. It uses the same lease, document pipeline, crawl flags and quotas.

```bash
npm ci --include=dev
npm run build -w @blue-lines/backend
/usr/bin/prlimit --version
/usr/bin/prlimit --as=201326592 --cpu=5 -- /usr/bin/pdftotext -v
cd apps/backend
node dist/knowledge-job.js --production JOB_UUID
```

For a Render one-off job based on the worker's Docker build, use `node dist/knowledge-job.js --production JOB_UUID` as its start command. To drain up to 20 queued Storage deletions, run `node dist/knowledge-job.js --production --cleanup` separately. [Render one-off jobs](https://render.com/docs/one-off-jobs)

## WordPress

1. Publish a chatbot and allow the exact WordPress home hostname in the chatbot configuration and its HTTPS origin on Render. Build the widget and verify the package with `npm run package:wordpress`.
2. Have the WordPress operator place `define( 'BLUE_LINES_AI_CHAT_ALLOWED_API_ORIGINS', array( 'https://RENDER_API_HOST' ) );` in `wp-config.php`. Use a trusted TLS certificate, an HTTPS origin on port 443, and no URL path.
3. Upload [blue-lines-ai-chat.zip](../integrations/wordpress/blue-lines-ai-chat.zip), activate it, and open **Settings → Blue Lines AI Chat**. Enter the approved Render origin and the public ID shown as `data-blai-bot` in the dashboard's installation snippet. Review the disclosure, approve the connection and save.
4. Select **Test connection**. WordPress verifies the exact origin, published bot, asset version, CORS and integrity without starting a session. Enable chat, purge page and CDN caches, and open an eligible public page to verify the launcher and a streamed greeting. [Plugin setup and packaging](../integrations/wordpress/README.md)

## Rollback

1. Disable the affected production flag and dependent flags in Render. For a widget incident, disable the affected bot or switch off `PRODUCTION_WIDGET_ENABLED`, deactivate the WordPress embed if needed, and purge page caches. Set both private queue settings to `false` with trusted SQL, suspend the worker or cron service, cancel active indexing jobs in the dashboard, and stop any active Render one-off runs. Inspect the job status and usage ledger before resuming.
2. Restore the last approved Render and Vercel builds and corresponding environment snapshots. Verify health, sign-in, disabled routes, tenant access and kept data. Restore the plugin and backend asset version together if a future release changes the integrity pin.
3. Leave the additive migration in place for application rollback. If the database change itself must be withdrawn, have SQL administration prepare and review a new migration restoring the old attachment policies and revoking the new RPCs after dependent applications have stopped. Avoid restoring a database snapshot over newer tenant data as part of a routine rollback.

## Dependency audit

A fresh lockfile audit reported two low, one moderate, and three critical package findings before the update. The extra low finding compared with the Render log was esbuild.

| Package | Dependency path | Update |
| --- | --- | --- |
| `cross-spawn` 7.0.6 (critical) | Root ESLint → cross-spawn | 7.1.2 |
| `vitest` 3.2.7 (critical) | Backend test tooling → vitest | 5.1.2 |
| `tinypool` 1.1.1 (critical) | Backend → vitest → tinypool | Removed by the Vitest update |
| `@vitest/mocker` 3.2.7 (moderate) | Backend → vitest → @vitest/mocker | 5.1.2 |
| `esbuild` 0.27.7 (low) | Widget build → esbuild, and backend → tsup / bundle-require / Vitest's Vite → esbuild | 0.28.2, including the targeted lockfile override |
| `minimatch` 11.0.9 (low) | Root typescript-eslint → @typescript-eslint/typescript-estree → minimatch | 11.0.10 |

These affected the build, lint, and test dependency tree. The post-update full-workspace audit reported zero findings. Continue to check the submitted lockfile in CI and review the Docker image's OS packages separately from the npm dependency audit.

## Phase 8 support rollout

See the [Phase 8 release order and feature gates](phase-8-conversations-crm-analytics.md#release-ordering-and-rollback) before enabling conversations, CRM, analytics, or visitor support. The Render knowledge worker keeps its existing environment and activation procedure.
