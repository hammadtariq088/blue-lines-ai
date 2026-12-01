# Blue Lines AI development progress

## Phase 1 | Verification pending

The developer confirmed that the application starts, Supabase Auth health responds, both migrations were deployed, four organizations exist, website registration and retrieval work, and both production builds passed. The dashboard database error was resolved.

The follow-up reviewed the authentication and authorization code, verified session handling and CRUD using fixtures, and replaced the deprecated local email Auth setting. Supabase CLI 3.4.0 validated the new configuration. Lint and type checking passed.

Live login, logout, session persistence, persistent CRUD, an audit of actual role assignments, and PostgreSQL isolation still require a designated test database and disposable accounts. Local DNS and socket restrictions limit independent live checks. Those Phase 1 checks remain open. See [the verification record](verification.md) for results and remaining checks.

## Phase 2 | Premium SaaS admin dashboard

Implemented the workspace shell with desktop collapse, a mobile navigation dialog, breadcrumbs, theme controls, account and notifications menus, and shared organization and website selection. All ten navigation destinations require authentication. Website requests retain the existing organization-scoped API. Switching organizations cancels old requests and clears the selected website.

Organization and website directories use the existing CRUD endpoints and add search, filters, sorting, pagination, creation and edit dialogs, and confirmed deletes. Pagination works on the records returned by the existing API, which caps each list at 100. Website records display their saved registration status without claiming verified connectivity. The overview and analytics use records within the selected scope, including monthly website registration counts based on persisted creation dates. Chatbots, knowledge ingestion, lead capture, the conversation inbox, and integration connections show their current availability. No migrations or production deployments were performed.

The Recharts package was unavailable. npm could not resolve registry.npmjs.org and the package was absent from the available cache. The chart currently uses a responsive CSS bar chart with month counts exposed to screen readers. Recharts integration remains open.

Workspace lint and type checking passed. Twelve focused tests passed, including four Phase 2 tests covering protected routes, organization switching, directory search/filter/pagination, and calendar aggregation. Static rendering confirmed the navigation controls have names, include all ten links, and provide the expected responsive markup. Tailwind/PostCSS compilation passed. The existing in-memory CRUD smoke check passed 12 CRUD and four cross-tenant cases using simulated Supabase responses. The full test command was attempted and Supertest could not bind its local socket. The backend build passed. The dashboard production build and local development server were blocked by port restrictions. The database test command still requires TEST_DATABASE_URL.

Browser testing remains open. On a host that can bind local ports, check mobile navigation and sidebar collapse, keyboard focus and Escape in dialogs and menus, dark and light themes, organization and website switches during navigation, and persistent CRUD using disposable data in a designated test project.

## Phase 3 | Private OpenAI chat engine

The overview and analytics now use responsive Recharts for the same database-derived registration series. Screen readers receive the monthly counts. Existing dashboard layout and business records were preserved.

Implemented the development-only chat engine with a server-side OpenAI Responses adapter, administrator and website scope checks, private conversations, Supabase message persistence, configurable instructions and escalation contact, English/Urdu/Roman Urdu guidance, SSE streaming, cancellation, and bounded retry and timeout handling. The new migration adds RLS for private transcripts and atomic reservation accounting for per-chatbot rates, per-chatbot daily budgets, and a project daily budget. The reservation includes a possible retry. Known usage and configured-rate cost estimates are logged. The internal Chatbots interface provides configuration, saved transcripts, and stop controls. No live service was called or migration applied.

The engine stays disabled until a developer approves a live test budget and configures a private development environment. When enabled, the backend binds to loopback and checks the caller's organization role and website on each chat request. Public endpoints and public ingress remain out of scope pending live security verification. Human handoff offers only approved contact information. A server-side guard blocks common verbatim prompt echoes. Model behavior still requires live evaluation and prompts must contain no secrets.

Verified lint, type checking, the backend build, and 21 focused tests using simulated OpenAI and Supabase responses. The nine chat tests exercise the approval gate, Responses request shape and events, unauthorized access, website mismatch, quota denial, instruction echo handling, successful streaming and metering, sanitized failures, cancellation, and timeout. npm accepted the offline lockfile dry run. Registry DNS blocked the SDK tarball, so actual SDK loading and live OpenAI behavior remain unverified. The pinned lock entry still needs npm-generated integrity on a connected machine.

Browser interaction checks and PostgreSQL RLS verification remain open. The new rollback-based SQL suite covers private transcript isolation, RPC grants, persistence, and quota rejection. It needs a designated disposable database with all migrations applied. Known sandbox-blocked Supertest, browser, and dashboard build checks were not repeated. On a suitable private host, run PostgreSQL and browser verification before approving live OpenAI tests. See [API documentation](api.md) for the activation steps and [Phase 1 verification](verification.md) for the earlier release gates.

## Phase 4 | Private knowledge base and retrieval

Implemented tenant-authorized source management for approved website URLs and sitemaps, PDFs, TXT, manual text, and FAQs. The dashboard uses its existing website switcher and layout. Sources are tied to one website and chatbot. A persisted job queue supports explicit single-job processing, cancellation, retry, re-indexing, hash deduplication, vector deletion, and private attachment cleanup. The worker and crawler are disabled by default. No live website was crawled and no live database changes were made.

The backend now imports the installed official OpenAI SDK 6.49.0 and shares client configuration with Phase 3. The existing pgvector column is declared as vector(1536). Startup and worker guards require that dimension in the target database before retrieval or embedding work. The embedding adapter requests 1536 dimensions and rejects mismatching vectors. Embeddings and extra retrieval context reserve against the existing atomic project and chatbot budgets. RAG ranks only authorized organization, website, chatbot, and model records. Chat responses keep matched citations, and the fallback offers human assistance if evidence is insufficient.

Workspace lint and type checking, the backend build, and 37 focused tests passed. The tests use a mocked SDK transport and Supabase fixtures for embedding dimensions, SSRF controls, sitemap discovery, indexing, quota denial, scoped deletion, retrieval, citations, and the no-evidence handoff. A synthetic PDF was extracted using the local Poppler process with resource limits. The rollback-based Phase 4 database suite covers indexing, scope exclusions, vector cleanup, permissions, budget reservations, and citations, but awaits a designated disposable migrated Supabase database.

Live Phase 1 and Phase 3 authentication, permissions, RLS, and browser verification remain outstanding. Phase 4 browser, real PostgreSQL isolation, Storage permissions, and live model behavior are also pending. The task did not repeat known sandbox-blocked browser, dashboard build or socket-based tests. No OpenAI call, public deployment, or production migration was performed. See [Knowledge base setup and operation](knowledge-base.md).

## Phase 5 | Custom chatbot builder

The Chatbots page now has a six-tab editor and a responsive desktop/mobile preview for the selected website. It supports business logos and avatars, colors, theme, launcher placement, welcome and suggested messages, language and personality, contact and lead preferences, allowed domains, and white-label attribution. The preview reads only widget fields and handles typing, suggestions, and launcher interactions locally. The four editable templates create no organization or website records. A real reply still requires a separate private test and an explicitly sent message.

The incremental builder migration stores draft and published widget settings and private AI settings in separate fields on the existing chatbot. Owner and administrator operations use the caller's Supabase session and exact website scope. Optimistic revisions protect save, publish, disable, duplicate, and delete operations. Publishing copies the saved draft as a snapshot and does not install a widget or expose any chat endpoints. Duplicates keep their website but begin unpublished without knowledge selections or transcripts. The private tester uses the saved draft. RAG checks the selected sources again against the existing site, bot, tenant, readiness, and model filters. Budget changes use the same advisory lock as atomic reservations.

Lint and type checking passed. The backend build and 44 focused tests passed, including seven builder tests for configuration shape and separation, PNG validation, publication prerequisites, role checks, revision conflicts, and the disabled AI test flag. A static preview check confirmed device controls, responsive width boundaries, RTL layout, escaped text, and hidden attribution. Tailwind/PostCSS compiled. The first dashboard build exposed an import resolution issue, which was corrected. The next build reached CSS processing and failed because Turbopack could not bind an internal port in the workspace. Browser interaction and mobile layout testing remain pending.

Phase 5 SQL assertions were added for persistence, snapshot separation, website and tenant authorization, knowledge assignment, revisions, disable, and duplication. They have not run because a disposable migrated Supabase test database was not configured. Outstanding live Phase 1 authentication and RLS, Phase 3 private AI security verification, and Phase 4 Storage and retrieval isolation checks remain open. Live AI and ingestion keep their disabled defaults. No migrations were applied, no existing business records were changed, and no live AI test or deployment was performed. See [Chatbot builder](chatbot-builder.md).

## Phase 6 | Embeddable website widget

Implemented a dependency-free Vanilla JavaScript and CSS widget in `apps/widget`. It runs inside a closed Shadow DOM and shares the preview's color, theme, contrast, and published configuration contract. It supports a launcher, responsive chat window, custom branding and white-label mode, English/Urdu/Roman Urdu, RTL layout, streaming with cancellation, history, reset, and support controls. Markdown, citations, and the rendering-only product card extension use DOM nodes and checked links. The consent form can open an email draft and sends no contact fields to the widget API.

The dashboard generates a versioned async installation snippet from each published chatbot's public identifier. The development API is unavailable by default, binds to loopback when enabled, and cannot mount in production. It validates exact origins and published domains, and uses signed 15-minute visitor tokens tied to an independent session, website, organization, chatbot, mode, and published revision. Atomic database counters and the Phase 3 ledger enforce request and token limits. Replies reuse the existing streaming service. Opt-in live retrieval uses the published chatbot knowledge selection. The standalone mock demo needs no credentials and uses no API calls.

Lint, workspace type checking, backend and optimized widget builds passed. Forty-nine focused backend tests and five widget tests passed. The integrated DOM fixture ran the built bundle with no network, verified duplicate suppression and multiple independent demo instances, checked mock streaming and citations, and verified RTL and responsive CSS. Headless Chrome failed before page load because the sandbox denied a socket operation. Real browser rendering, mobile and WordPress theme testing, and the full dashboard build remain open.

The incremental SQL migration and rollback fixture suite were not run because a disposable migrated database was unavailable. Live session, shared quota, PostgreSQL RLS, Storage, and model acceptance checks remain open, including prior phase security requirements. No production migration, live OpenAI call, ingestion run, or public deployment was performed. See [Website widget](widget.md) for demo and private installation commands.

## Knowledge ingestion quota reservation fix

The ingestion branch of `public.knowledge_reserve` used an ambiguous `actor` reference while checking the job lease. Migration `202612010001_fix_knowledge_reservation_scope.sql` qualifies the function parameter and preserves the RPC signature, grants, advisory lock, and existing budgets. The worker reports PostgreSQL SQLSTATE `42702` in its sanitized quota diagnostics.

Lint, workspace type checking, the backend build, and 46 focused backend tests passed. A mocked PostgREST response verified failure recording and confirmed that a rejected reservation makes no embedding request. The PostgreSQL regression fixtures await a disposable `TEST_DATABASE_URL`. No migrations, live ingestion, or OpenAI calls were run. See the [read-only quota checks and retry instructions](knowledge-base.md#quota-reservation-checks).

## Knowledge ingestion budget accounting and diagnostics

The ingestion CLI makes one SDK attempt per embedding batch and now reserves for that attempt. Query embeddings retain their retry allowance. Migration `202612010002_knowledge_quota_reasons.sql` reports chatbot budget, project budget, both budgets, or the rolling embedding rate limit under the existing atomic lock. Historical holds and usage records were preserved. The [quota queries](knowledge-base.md#quota-reservation-checks) show recorded usage separately from admission charges and show which checks block a supplied batch amount.

Lint, workspace type checking, the backend build, and 69 socket-free backend tests passed. The SQL fixtures await a disposable `TEST_DATABASE_URL`. Loopback socket checks are blocked in this environment. No migrations, live ingestion, or OpenAI calls were run. The historical quota failure reason and live balances still require a database snapshot and the denied batch amount.

## Internal chat usage settlement

Migration `202612010003_ai_quota_settlement.sql` makes the shared quota ledger account for verified final usage and charge pending or unknown work at its full estimate. Chat and query embeddings now make one SDK attempt, and linked RAG context settles with the parent chat usage. The private chatbot tester shows scoped balances, estimated cost, and the next UTC reset. Project-wide totals require platform administrator access in addition to access to the selected chatbot. Historical holds were preserved.

Lint, workspace type checking, the backend and widget builds, 72 socket-free backend tests, and five widget tests passed. The dashboard production build passed with webpack and Next's TypeScript API mode. Next's default TypeScript CLI capture returned empty configuration output in this environment. The database suite and two-connection lock test await a disposable `TEST_DATABASE_URL`. No migrations were applied and no paid OpenAI requests were made. See [Private AI usage and quota settlement](ai-quota.md).
