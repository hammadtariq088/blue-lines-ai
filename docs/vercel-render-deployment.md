# Deploy Blue Lines AI on Vercel and Render

The dashboard runs on Vercel, the Express API and approved ingestion jobs run on Render, and Supabase provides Auth, Postgres, Storage and pgvector. Apply changes to a disposable staging project first. Keep automatic production deploys off until the rollout is approved.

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

The production API binds to `0.0.0.0:$PORT`. The development server binds to `127.0.0.1`. `GET /health` checks process liveness. `GET /ready` verifies that PostgREST can reach the installed production schema with the public key. When a privileged chat or ingestion feature is active, it also checks the server-side RPC key. Probes use short timeouts and cache the result for five seconds. They use neither the chat nor the embeddings endpoint. [Render web services](https://render.com/docs/web-services) · [Health checks](https://render.com/docs/health-checks) · [Shutdown behavior](https://render.com/docs/deploys)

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

Review the deployed migration history and snapshot the database before the approved migration window. For an existing project already through `202612010007_widget_connection_status.sql`, the required addition is [202612050001_production_runtime.sql](../supabase/migrations/202612050001_production_runtime.sql). It adds the readiness probe, caller-scoped knowledge and test-conversation operations, and an insert-only Storage policy restricted to existing attachment sources. On a fresh Supabase project, apply every file in [supabase/migrations](../supabase/migrations) in timestamp order. Preserve deployed migration history and existing business records. Keep seeds and regression fixtures out of production.

First verify with a disposable Supabase stack from the repository root using `supabase start`, `supabase db reset --local --no-seed`, and `TEST_DATABASE_URL=<disposable-connection-string> npm run test:db`. Before the approved hosted migration, use `supabase migration list` and `supabase db push --dry-run` against the explicitly confirmed project. Have the release operator apply the reviewed migrations separately. Leave Render's pre-deploy migration hook empty.

## Feature activation checklist

1. Start with every `PRODUCTION_*_ENABLED` flag set to `false`. Verify `/health` and `/ready` return 200, an unauthenticated request to `/api/organizations` returns 401, and the widget routes are absent. Verify dashboard sign-in, exact CORS and denial between tenants.
2. Set `PRODUCTION_CHATBOT_MANAGEMENT_ENABLED=true` to enable the authenticated builder. Set `PRODUCTION_KNOWLEDGE_ENABLED=true` to manage sources and upload attachments. Neither operation requires an OpenAI key. Test attachment upload in staging, including rejection for a user from a different organization.
3. Set `PRODUCTION_CHAT_TESTING_ENABLED=true` to enable authenticated, owner/admin-only conversations against saved chatbot drafts. Configure `SUPABASE_PRODUCTION_RPC_KEY`, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_MAX_OUTPUT_TOKENS=512`, `OPENAI_DAILY_TOKEN_BUDGET=200000`, `OPENAI_INPUT_USD_PER_MILLION`, and `OPENAI_OUTPUT_USD_PER_MILLION`. Use an approved Responses API model and its current standard token prices in USD per million. Tune the output limit and budget under the approved spend policy. [OpenAI pricing](https://developers.openai.com/api/docs/pricing)
4. Set `PRODUCTION_INGESTION_ENABLED=true` to allow administrators to queue approved knowledge. Set `OPENAI_EMBEDDING_MODEL=text-embedding-3-small` and `OPENAI_EMBEDDING_USD_PER_MILLION=0.02` for that model's standard price, along with the OpenAI project key, production RPC key and shared daily budget. Keep the embedding model and global token budget consistent across the API and job runtimes. Reindex selected sources before switching models. For authorized website sources also set `PRODUCTION_CRAWL_ENABLED=true`, `KNOWLEDGE_CRAWL_CONTACT` to the operator's contact email, and start with `KNOWLEDGE_CRAWL_MAX_PAGES=4`. Crawl bounds, same-site URL checks, public address checks and robots enforcement apply per job. [Embedding model pricing](https://developers.openai.com/api/docs/models/text-embedding-3-small)
5. Set `PRODUCTION_HYBRID_RAG_ENABLED=true` with knowledge management and at least one chat runtime. Supply the embedding model and rate and start with `KNOWLEDGE_MIN_SIMILARITY=0.72`. Without hybrid retrieval, the private test route replies to supported greetings and gives a fallback for questions that need knowledge.
6. For public launch, choose the Ready sources assigned to the chatbot, add the exact approved hostnames in **Chatbots → Deployment**, save and publish. Populate `PRODUCTION_WIDGET_ORIGINS` with the corresponding exact HTTPS origins, without paths, wildcards or custom ports. Generate `PRODUCTION_WIDGET_SIGNING_KEY` using `openssl rand -hex 32` and set `PRODUCTION_WIDGET_ENABLED=true` alongside hybrid retrieval and the chat and embedding settings above. Set `WIDGET_ASSET_DIR=../widget/dist` if overriding the default. The live runtime checks the published chatbot and configured host on session creation. Republishing or disabling a chatbot invalidates its earlier sessions. Signed visitor tokens expire after 15 minutes and are bound to the exact origin, tenant, website, chatbot and session.
7. Confirm that unapproved origins and unpublished chatbots fail, a visitor token cannot read dashboard routes, and two visitors get independent histories. Check the versioned asset for the approved origin's CORS header and the pinned digest. Exercise SSE using a greeting, which uses a local reply. Inspect that the request gets `text/event-stream` and receives `ready`, `delta` and `done` events. Run paid staging calls only under separate approval.

Authenticated management and attachment writes use the verified caller's Supabase JWT and tenant checks. The production switches gate the Express routes. After migration, Supabase continues to enforce its own authenticated RPC and Storage grants. The server-only RPC key powers trusted reservation, retrieval, settlement, visitor and worker operations where the browser must never control the budget or usage report. Dashboard and visitor chat use the same quota ledger. The public runtime selects published knowledge exclusively. Allowed origins constrain browsers and do not prove a visitor's identity. The database rate limits and budget also apply to requests from non-browser clients. Schedule `select public.widget_prune();` with trusted SQL administration after reviewing the visitor retention policy.

## Approved ingestion jobs

The web process only queues jobs. A release operator runs one explicit job UUID at a time and verifies permission to crawl the selected website before approving a URL or sitemap job. Use a Render one-off job based on the approved build. For a native Render build, verify the toolchain on that image first.

```bash
/usr/bin/prlimit --version
/usr/bin/prlimit --as=201326592 --cpu=5 -- /usr/bin/pdftotext -v
cd apps/backend && exec node dist/knowledge-job.js --production JOB_UUID
```

The job checks its production configuration, document tools and vector dimensions before claiming the UUID. It stops after one job, using the existing lease, cancellation checks, deadline, shared quota and source-scoped commit. If interrupted, check job state before requeueing. An expired processing lease can be replaced by requeueing the source through the dashboard. Avoid automatically resubmitting the same job. Use the same command with `--cleanup` in place of the UUID as a separate approved job to drain up to 20 queued Storage deletions. Cleanup requires production knowledge management and the RPC key. [Render one-off jobs](https://render.com/docs/one-off-jobs)

If the native runtime lacks Poppler or prlimit, select Render's Docker runtime and use the root [Dockerfile](../Dockerfile). Its web command is `node dist/server.js`. For a one-off job on the same Docker artifact, use `node dist/knowledge-job.js --production JOB_UUID` from the image's working directory. The image verifies Poppler under prlimit during the build and runs the service as a non-root user. No continuous polling process is required.

## WordPress

1. Publish a chatbot and allow the exact WordPress home hostname in the chatbot configuration and its HTTPS origin on Render. Build the widget and verify the package with `npm run package:wordpress`.
2. Have the WordPress operator place `define( 'BLUE_LINES_AI_CHAT_ALLOWED_API_ORIGINS', array( 'https://RENDER_API_HOST' ) );` in `wp-config.php`. Use a trusted TLS certificate, an HTTPS origin on port 443, and no URL path.
3. Upload [blue-lines-ai-chat.zip](../integrations/wordpress/blue-lines-ai-chat.zip), activate it, and open **Settings → Blue Lines AI Chat**. Enter the approved Render origin and the public ID shown as `data-blai-bot` in the dashboard's installation snippet. Review the disclosure, approve the connection and save.
4. Select **Test connection**. WordPress verifies the exact origin, published bot, asset version, CORS and integrity without starting a session. Enable chat, purge page and CDN caches, and open an eligible public page to verify the launcher and a streamed greeting. [Plugin setup and packaging](../integrations/wordpress/README.md)

## Rollback

1. Disable the affected production flag and dependent flags in Render. For a widget incident, disable the affected bot or switch off `PRODUCTION_WIDGET_ENABLED`, deactivate the WordPress embed if needed, and purge page caches. Stop submitting ingestion jobs and explicitly cancel any active Render one-off jobs. Jobs already running retain their launch configuration.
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
