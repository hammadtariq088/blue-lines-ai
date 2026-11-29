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
