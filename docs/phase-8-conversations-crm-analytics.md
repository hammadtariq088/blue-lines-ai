# Phase 8 · Conversations, CRM, support, and analytics

Phase 8 adds the customer inbox, human support, lead capture and CRM, business and AI usage analytics, notifications, and a versioned website widget. Both new runtime gates default to false. No hosted deployment or migration is included.

## Workspace behavior

- **Conversations** uses the existing conversation and message tables. Organization and website follow the workspace switchers. The inbox filters by chatbot, creation date, lifecycle, assignment, unread, channel, and handling. Customer sessions and the caller’s private tests have separate views. Transcript pages display the most recent messages first, with chronological order within each page. The right panel shows voluntarily submitted contact details, lead link, tags, notes, status, assignment, and recent activity.
- **Human support** uses separate lifecycle (open, pending, resolved, closed) and handling (AI, requested, human). The assigned agent sends manual replies. An agent can take an unassigned conversation, assign it to a permitted member, or release it to AI. An owner or administrator can manage assignments across the organization. Incoming messages remain available while an agent is requested or assigned. Transcript exports and deletion require an owner or administrator.
- **Leads** offers a table and pipeline with the same filters and 25-record result pages. Dragging and the card’s stage selector use the same server transition. Lead details show contact information, source, consent, assignments, tags, priority, follow-up, and activity. Email and WhatsApp links open the operator’s client. Follow-up dates use the operator’s browser timezone when entering or displaying the time.
- **Capture settings** are scoped to one chatbot. Owners and administrators can select any of the twelve fields, customize labels and disclosure, require fields, and choose a single form or one question at a time. The visitor opens Support voluntarily and must confirm consent before submission. A settings revision binds the submission to the disclosure shown. One lead is recorded for each source conversation. The widget shows a receipt only after the database returns success. Ordinary chat needs no contact form. The structured form is independent of the assistant prompt and uses no extra model call.
- **Notifications** are persisted per organization member. The bell polls while the dashboard is visible and links to the affected thread, lead, source, or usage view. Incoming-message notifications coalesce while unread. Assignment, handover, due dates, ingestion failure, and usage limits use resource or time-based deduplication. Follow-up reminders are generated when the assignee fetches the bell. Ingestion-failure and quota-limit notices go to organization owners and administrators. Preferences affect future delivery. Delivery is in-app.
- **Retention** supports individual transcript and lead deletion, scoped lead CSV export, and bounded organization-wide purge (100 eligible records per action). Transcript purges cover resolved and closed conversations last active before the UTC cutoff. Lead purges use lead creation dates. Deleting a conversation revokes its visitor session, removes its messages and notes, and detaches retained leads. Delete the lead separately to remove its contact and consent data. A transcript export is capped at 5,000 messages. CSV export is capped at 10,000 matching records and neutralizes spreadsheet formulas. Set a retention policy appropriate for the workspace and operate the purge explicitly.

## Runtime and isolation

The staff API uses the verified caller’s Supabase token. Database functions check current membership and scope queries by organization and resource. The new CRM operations require actual organization membership, including for platform administrators who want access to customer data. The existing platform administrator restrictions on project-wide spend and quota remain in place. Conversation and lead ownership references use composite tenant keys. RLS controls direct reads and private notification data has no browser grants.

The widget uses the existing exact-origin allowlist and published-revision checks. The 15-minute bearer remains the normal credential. Opted-in sessions can obtain another short bearer with an origin-bound renewal credential held in session storage for up to 24 hours from creation. Renewal checks the current published revision and the existing database session. It cannot read messages or change state on its own. Reset, disable, republication, retention deletion, and expiry revoke access. The browser only receives the current visitor’s transcript and public configuration.

The takeover, leave, state, and reply operations use the same per-session transaction lock. AI admission and completion continue to use the global quota lock, acquired before the session lock. Handling changes advance a revision. Existing SSE replies are provisional until the gated finish writes a reply. The stream checks its revision before retrieval and generation and every 1.5 seconds while running. A superseded stream cannot persist a reply. Work already dispatched can incur cost. The existing settlement paths record known usage or retain conservative accounting for uncertain work.

Visitor polling runs every seven seconds for up to 60 checks per activation, only while chat is open or support is requested/assigned, and pauses while the browser tab is hidden. Reopening restarts the polling budget in a valid session. A reply is announced inside the widget and marked on the closed launcher while the page is present. The widget uses no visitor realtime subscription and sends no email or browser push.

## Metric definitions

API date filters are inclusive UTC calendar dates. Internally, queries use a half-open timestamp window from the first UTC midnight to the midnight after the last day. Conversation and lead screens display timestamps in the viewer’s browser timezone. Historical widget activity recorded outside the Phase 8 support runtime is absent from the business metrics. Private tests are excluded from business metrics. The usage ledger includes private tests and ingestion where charges exist.

| Measurement | Definition |
| --- | --- |
| Conversations and unique visitor sessions | Customer conversations created during the range. The session is anonymous and independent per conversation. The count measures sessions rather than identifying people across devices or conversations. |
| Active and resolved | Current lifecycle state among customer conversations started in the range. Active includes open and pending. Resolved counts the resolved state. |
| Messages and AI/human responses | Persisted visitor, assistant, and agent messages created in the range. Deterministic assistant replies are counted as assistant responses. |
| Generated, qualified, and converted leads | Consented widget leads created in the range, classified by current stage. Qualified includes qualified, proposal sent, negotiation, and converted. |
| Capture rate | Customer conversations started in the range with a currently retained lead ÷ customer conversations started in the range. |
| Conversion rate | Currently converted leads created in the range ÷ consented leads created in the range. |
| Knowledge fallback rate | Persisted knowledge fallbacks ÷ assistant replies with a recorded knowledge outcome. Deterministic greetings and other social replies have no knowledge outcome. |
| Human handover rate | Conversations started in the range that ever requested or entered human support ÷ customer conversations started in the range. |
| Response latency | Time from a linked visitor message to its first persisted AI or human reply, grouped by reply UTC date. Repeated replies to the same message, unlinked messages, and interrupted streams are excluded. This is time to persistence. The dashboard displays average, p50, and p95 when measured. |
| Count and rate availability | Counts use zero for an empty scope. Rates with an empty denominator and latency with no samples show unavailable. |

AI usage is derived server-side from the existing reservation ledger. Input and output splits require a verified single-attempt usage record whose totals agree with the ledger. A separate total records verified chat tokens where a split is unavailable. Verified totals distinguish chat with retrieval, knowledge indexing, catalog embeddings and unclassified historical embeddings. See [AI quotas](ai-quota.md). Finalized uncertainty and pending reservations are shown separately and both contribute to accounted usage. Day and month groups use reservation creation time in UTC. Remaining chatbot quota uses the current UTC day and carries pending holds across midnight, matching admission. The estimated USD field sums historical estimates stored at settlement from the configured model-specific rates. It is an estimate for records with available cost, and can be lower than the actual provider invoice. Organization-level API usage responses reveal no other organization’s budget or usage.

## Files and API surface

- **Database** · [CRM, support and RLS migration](../supabase/migrations/202612170001_support_crm.sql) and [analytics and readiness migration](../supabase/migrations/202612170002_support_analytics.sql). Both build on the existing organizations, websites, chatbots, memberships, conversations, messages, leads, knowledge jobs and quota tables. New records are used for activity, per-user read state, notifications and preferences.
- **API and contracts** · [staff routes](../apps/backend/src/support.ts), [widget routes](../apps/backend/src/widget/routes.ts), [visitor credentials](../apps/backend/src/widget/tokens.ts), [feature validation](../apps/backend/src/production.ts), [readiness](../apps/backend/src/readiness.ts), and [shared schemas](../packages/shared/src/support.ts).
- **Dashboard** · [Conversations](../apps/dashboard/src/components/conversations-inbox.tsx), [Lead CRM](../apps/dashboard/src/components/lead-crm.tsx), [Analytics](../apps/dashboard/src/components/business-analytics.tsx), [Notifications](../apps/dashboard/src/components/support-notifications.tsx), and shared workspace controls.
- **Widget and integration** · [widget source](../apps/widget/src/widget.js), [transport](../apps/widget/src/transport.js), [widget build](../apps/widget/scripts/build.mjs), [WordPress plugin](../integrations/wordpress/blue-lines-ai-chat/blue-lines-ai-chat.php), [WordPress release contract](../integrations/wordpress/blue-lines-ai-chat/widget-release.php), [installable ZIP](../integrations/wordpress/blue-lines-ai-chat.zip), and the Docker asset copy.
- **Tests** · [SQL regression](../supabase/tests/support_crm.sql), [two-connection takeover test](../scripts/test-support-race.mjs), [staff validation and CSV](../apps/backend/test/support.test.ts), [visitor HTTP and SSE](../apps/backend/test/widget-routes.test.ts), and [UTC date calculations](../apps/dashboard/test/business-analytics.test.tsx).

Staff paths are relative to `/api/support/:organizationId`.

| Methods | Paths | Access |
| --- | --- | --- |
| GET | `/configuration`, `/conversations`, `/conversations/:id`, `/leads`, `/leads/:id`, `/analytics` | Organization member |
| PATCH | `/conversations/:id`, `/leads/:id` | Organization member with action and assignment checks |
| GET | `/conversations/:id/export`, `/leads/export`, `/usage` | Organization owner or administrator |
| GET, PATCH | `/chatbots/:id/lead-form` | Member read, owner or administrator write |
| GET, PATCH | `/notifications` | Current member’s notifications and preferences |
| POST | `/retention` | Organization owner or administrator |

New visitor endpoints use the same `/widget/v1` prefix and gate.

| Method and path | Purpose |
| --- | --- |
| POST `/widget/v1/handover` | Request human support on the signed visitor session |
| POST `/widget/v1/lead` | Validate consent, revision, and structured lead fields, then return the receipt |
| POST `/widget/v1/resume` | Exchange the scoped renewal credential for a fresh short bearer |
| Existing `/init`, `/session`, `/messages` | Return support state and form configuration when enabled. Human-mode messages persist with no AI request. |
| Existing `/connection` | Add an explicit runtime label. Check the requested release, or use the previous release for the original plugin contract. This probe creates no session and makes no provider request. |

## Release, ordering, and rollback

| Setting | Safe default | Dependency |
| --- | --- | --- |
| `SUPPORT_WORKSPACE_ENABLED` | `false` | Both Phase 8 migrations and authenticated organization members |
| `PRODUCTION_WIDGET_SUPPORT_ENABLED` | `false` | Production mode, the support workspace, and the existing `PRODUCTION_WIDGET_ENABLED` configuration and dependencies |

1. Apply the two migrations in order to a disposable Supabase project. Verify RLS, claims, quotas, support races, and the hosted HTTP surface on staging. Take the usual database backup and obtain approval before applying migrations to a hosted production project.
2. Release the Render API and verify readiness with the new support schema. The existing production widget still requires its independent flag, a dedicated signer and RPC credential, exact approved HTTPS origins, the published chatbot, and the existing RAG and OpenAI configuration. The Render knowledge worker and explicit-UUID command retain their existing execution paths.
3. Release the dashboard to Vercel, enable the staff workspace in the authorized environment, and check that staff roles, scoped exports and notifications work.
4. Verify both immutable asset paths, CORS, and bytes before upgrading WordPress. Widget **0.7.0** uses digest `sha256-G0kQJMyq4nd1Ta2O6+R0qbhjfZQEUd1tmKeukAM1WaQ=`. The build includes exact archived **0.6.1** bytes and the API returns the legacy release for the original plugin probe. No new dependency ships in the widget.
5. Install WordPress plugin **0.2.0**, run **Test connection**, confirm its website origin, verify CSP and frontend cache behavior, and clear page caches. The old plugin labeled both live runtimes “development live test” because it only received and parsed a mock Boolean. The new plugin reports the explicit runtime while supporting a mode-unknown label for older compatible responses. The old string by itself cannot identify the deployed mode.
6. Enable visitor support separately after staging approval. For rollback, switch off visitor support first and keep the migrations. The previous plugin and asset remain compatible at the prior route. If the API must roll back to a build that predates 0.7.0, restore the matching 0.1.0 plugin/snippet first or keep serving the 0.7.0 immutable asset and compatible contract during transition. Download the ZIP from the previous release when rolling back WordPress.

| Widget build | Minified | Gzip |
| --- | ---: | ---: |
| 0.6.1 | 23,410 bytes | 9,322 bytes |
| 0.7.0 | 33,639 bytes | 12,431 bytes |
| Growth | 10,229 bytes | 3,109 bytes |

Most of the added bytes implement consent forms, human handover and replies, session renewal and polling, three-language status labels, and transcript presentation. The gzip build limit is 13,000 bytes. WordPress ZIP SHA-256 is `9d4c2a50525ab866ffc1652625500aa7ef2fb8e8fa31fb99dd25867866626e5a`.

## Verification status

| Local check | Result |
| --- | --- |
| `npm run lint` and `npm run typecheck` | Passed. |
| `npm test` | Passed 124 tests across backend (114), dashboard (4), and widget (6). Provider calls were mocked. |
| `npm run test:db` | Passed on PostgreSQL 17.12 and pgvector 0.8.7 with disposable Supabase Auth, roles, and Storage schema fixtures. The suite replays a takeover and competing AI finish on separate connections. It checks tenant, site and session scope, private test exclusion, human delivery, consent revision, lead deduplication, exports, notifications, analytics, quotas, and the existing concurrent knowledge worker. |
| `npm run build` | Passed backend, dashboard (Next.js/webpack), and widget builds. |
| `npm run test:demo -w @blue-lines/widget` | Passed packaged widget boot, duplicate handling, isolated demo instances, SSE, citations, RTL, and viewport CSS checks. |
| Chrome smoke with local fixtures | Passed the widget at desktop and 360 px mobile widths, including focus, Escape, handover, human reply, and the gradual consent form. Passed the dashboard desktop inbox and authorized composer, and the mobile keyboard stage selector and lead drawer. |
| `npm run package:wordpress`, ZIP check, PHP lint, and WordPress HTTP fixture | Passed a disposable WordPress 6.9.4 installation on PHP 8.1 with SQLite. Verified ZIP activation, permissions, nonce-protected connection checks, asset integrity, page/device visibility, one widget enqueue, deactivation, and local uninstall. |
| `npm audit --json` | Passed with zero reported vulnerabilities. |

- **Hosted verification remains open** · Auth/Storage and PostgREST behavior on hosted Supabase, Render API ingress and SSE, the Docker image in the Render environment, Vercel dashboard interactions against staging data, and WordPress site-specific CSP/theme/plugin compatibility. The public Render health request did not return within the timeout. Verifying the runtime of a specific installed WordPress instance requires its approved origin and public chatbot ID.
- No model request was sent to OpenAI. No hosted migrations, production data changes, feature activation, or deployments were made.

<details>
<summary>Complete changed-file inventory</summary>

- `.env.example`
- `Dockerfile`
- `apps/backend/.env.example`
- `apps/backend/render.env.example`
- `apps/backend/src/app.ts`
- `apps/backend/src/production.ts`
- `apps/backend/src/readiness.ts`
- `apps/backend/src/support.ts`
- `apps/backend/src/widget/routes.ts`
- `apps/backend/src/widget/tokens.ts`
- `apps/backend/test/production.test.ts`
- `apps/backend/test/support.test.ts`
- `apps/backend/test/widget-routes.test.ts`
- `apps/dashboard/src/app/(workspace)/analytics/page.tsx`
- `apps/dashboard/src/app/(workspace)/conversations/page.tsx`
- `apps/dashboard/src/app/(workspace)/leads/page.tsx`
- `apps/dashboard/src/components/business-analytics.tsx`
- `apps/dashboard/src/components/conversations-inbox.tsx`
- `apps/dashboard/src/components/knowledge-management.tsx`
- `apps/dashboard/src/components/lead-crm.tsx`
- `apps/dashboard/src/components/overview.tsx`
- `apps/dashboard/src/components/shell.tsx`
- `apps/dashboard/src/components/support-common.tsx`
- `apps/dashboard/src/components/support-notifications.tsx`
- `apps/dashboard/src/components/ui/button.tsx`
- `apps/dashboard/src/lib/analytics-dates.ts`
- `apps/dashboard/src/lib/api.ts`
- `apps/dashboard/test/business-analytics.test.tsx`
- `apps/widget/package.json`
- `apps/widget/releases/0.6.1/widget.js.gz`
- `apps/widget/scripts/build.mjs`
- `apps/widget/src/demo-data.js`
- `apps/widget/src/strings.js`
- `apps/widget/src/style.css`
- `apps/widget/src/transport.js`
- `apps/widget/src/widget.js`
- `docs/development-progress.md`
- `docs/phase-8-conversations-crm-analytics.md`
- `docs/vercel-render-deployment.md`
- `docs/widget.md`
- `integrations/wordpress/README.md`
- `integrations/wordpress/blue-lines-ai-chat.zip`
- `integrations/wordpress/blue-lines-ai-chat/blue-lines-ai-chat.php`
- `integrations/wordpress/blue-lines-ai-chat/readme.txt`
- `integrations/wordpress/blue-lines-ai-chat/widget-release.php`
- `integrations/wordpress/tests/http-fixture.php`
- `package-lock.json`
- `packages/shared/src/chatbot-builder.ts`
- `packages/shared/src/index.ts`
- `packages/shared/src/support.ts`
- `packages/shared/src/widget-contract.ts`
- `scripts/test-db.mjs`
- `scripts/test-support-race.mjs`
- `supabase/migrations/202612170001_support_crm.sql`
- `supabase/migrations/202612170002_support_analytics.sql`
- `supabase/tests/support_crm.sql`

</details>
