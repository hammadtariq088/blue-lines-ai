# Phase 1 API

Base URL: http://localhost:4000. Protected requests require `Authorization: Bearer <Supabase access token>`. JSON request bodies use `Content-Type: application/json`. Success responses have `{ "data": ... }`; deletions return 204. Errors have `{ "error": { "message": "...", "requestId": "..." } }` (rate-limit responses have only message). Lists are limited to 100 records.

| Method | Route | Body / requirement |
| --- | --- | --- |
| GET | /health | Public liveness, no external connectivity claim |
| GET | /api/organizations | Accessible organizations |
| POST | /api/organizations | `{ "name": "Blue Lines Tech" }`; atomic owner creation |
| GET | /api/organizations/:organizationId | Member or platform admin |
| PATCH | /api/organizations/:organizationId | `{ "name": "New name" }`; owner/admin |
| DELETE | /api/organizations/:organizationId | Owner or platform admin; cascading permanent deletion |
| GET | /api/organizations/:organizationId/websites | Member or platform admin |
| POST | /api/organizations/:organizationId/websites | `{ "name": "Blue Lines Art", "url": "https://bluelinesart.com/" }`; owner/admin |
| GET | /api/organizations/:organizationId/websites/:websiteId | Member or platform admin |
| PATCH | /api/organizations/:organizationId/websites/:websiteId | name and/or url; owner/admin |
| DELETE | /api/organizations/:organizationId/websites/:websiteId | Owner/admin; cascading permanent deletion |

Requests cannot set organization_id, roles, IDs, or timestamps in bodies. URLs are stored as metadata only. Status codes include 400 for invalid input, 401 for an invalid or missing token, 403 for forbidden access, 404 for an absent or inaccessible record, 409 for a duplicate, 413 for an oversized body, 429 for throttling, 500 for internal errors, and 503 when Supabase Auth is temporarily unreachable or returns a retryable error.

## Phase 3 private chat tests

The internal engine is off by default and can run only in development. With explicit live-test approval it binds the backend to `127.0.0.1`. Keep the dashboard on the private development network too, and leave these routes out of reverse proxies and public ingress. Routes are absent when the engine is disabled. Each request needs a normal Supabase bearer token, an owner or administrator membership in the organization, and a website in that organization. Global platform privileges alone do not grant private chat access.

The prefix is `/api/organizations/:organizationId/websites/:websiteId/internal-chat/chatbots`. IDs are UUIDs. The API and SQL both verify the website and chatbot hierarchy. Internal transcripts belong to the user who created them. Metadata responses exclude instructions and contacts.

| Method | Under prefix | Result |
| --- | --- | --- |
| GET | `/` | Up to 50 chatbot summaries for the website |
| POST | `/` | Create a draft chatbot with private test settings |
| PATCH | `/:botId` | Replace test settings |
| GET | `/:botId/conversations` | Up to 20 recent conversations owned by the caller |
| POST | `/:botId/conversations` | Create a private test conversation |
| PATCH | `/:botId/conversations/:threadId/close` | Close a test conversation to new messages |
| GET | `/:botId/conversations/:threadId/messages` | Up to 80 persisted messages, ordered oldest first |
| POST | `/:botId/conversations/:threadId/messages` | Reserve quota and stream a reply from a body of `{"message":"..." }` |

Chatbot configuration takes `name`, `instructions` (up to 3,000 characters), `contact` (up to 240), `dailyTokens` (1,000–1,000,000), and `requestsPerMinute` (1–10). The request replaces all of these settings. Use only approved facts and public human contact details. Avoid credentials and confidential business information. The system policy and server-side output guard suppress prompt disclosure attempts and common verbatim echoes. Paraphrases and transformed text remain a model risk. The model receives no credentials, tools or access to orders, inventory, or accounts.

The chat message limit is 2,000 characters. The server uses up to ten previous messages truncated at 2,000 characters each. Test conversations have an 80-message cap and allow one in-flight reply. The browser sends an authenticated POST and consumes UTF-8 SSE. Events are `ready`, `delta` with a `text` field, `done` with a `limited` field, or a sanitized `error`. A `done` event follows persisted assistant text and usage. A failed, cancelled, or timed-out turn may retain the submitted user message. Client disconnect cancels generation. Model generation has a 30-second overall deadline and can retry a transient failure once before response streaming. The Responses request sets `store: false` and supplies no tools.

HTTP 409 signals a reply already in progress. HTTP 429 signals a rate, reserved-token budget, or conversation limit. Budget reservations are atomic and shared across backend processes using PostgreSQL. They count conservatively estimated tokens and cover a single SDK attempt, use UTC days, and remain charged on uncertain or failed work. They are admission limits rather than guaranteed OpenAI billing caps. Actual token counts from terminal events and rate-based USD estimates are recorded in `usage_logs`. The estimates use configured rates and do not apply cache or tier discounts. Provider billing is the source for final charges.

### Development activation

1. Install the official SDK with the workspace dependencies. The package is pinned in the manifest and lockfile. This checkout could validate the lockfile shape, but the npm tarball could not be fetched due to workspace DNS restrictions. Regenerate the npm integrity entry from the registry when dependencies are installed on a connected machine.
2. Apply all migrations through `202612270001_independent_ai_quotas.sql` to a designated private development Supabase project. Run `npm run test:db` using that disposable migrated database before enabling live calls.
3. Set backend-only `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL`, `OPENAI_MAX_OUTPUT_TOKENS`, and `OPENAI_INPUT_USD_PER_MILLION` / `OPENAI_OUTPUT_USD_PER_MILLION` using approved models, budget and current pricing. Configure the [database quota policy](ai-quota.md) before enabling chat.
4. Supply `SUPABASE_CHAT_RPC_SERVICE_KEY` for **that development project** on the backend. It is used only by the three narrowly scoped, service-only chat RPCs. All regular reads and the existing CRUD APIs retain the caller's authenticated Supabase client. Never supply this privileged key to Next.js. Configure CORS for the local dashboard and set its API URL to `http://127.0.0.1:4000` if needed.
5. After the developer approves live testing and the budget, set `INTERNAL_CHAT_ENABLED=true` and `OPENAI_LIVE_TEST_APPROVED=true` with `NODE_ENV=development`. Also apply an appropriate spend limit or alert on the OpenAI development project. Use disposable users and sample conversations. Open the dashboard, select an organization and website, then use **Chatbots**.

SDK reference: [OpenAI Responses streaming](https://github.com/openai/openai-node/blob/main/docs/streaming.md), [client configuration](https://github.com/openai/openai-node/blob/main/docs/configuration.md).

## Phase 4 private knowledge and retrieval

See [Knowledge base and private ingestion](knowledge-base.md) for source endpoints, opt-in flags, the single-job worker command, and scoped retrieval. The official OpenAI SDK is installed and imported directly by the backend in Phase 4. The Phase 3 note above about a missing SDK tarball describes the earlier workspace state.

## Phase 5 private chatbot configuration

See [Chatbot builder](chatbot-builder.md) for the authenticated authoring endpoints, optimistic revisions, snapshot publication, and the separate private AI test workflow. Publication has no public runtime or installation side effect.

## Phase 6 development widget

See [Website widget](widget.md) for the disabled-by-default routes, session and origin policy, standalone demo, and private installation procedure.
