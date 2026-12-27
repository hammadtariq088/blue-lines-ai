# Phase 6 website widget

For the opt-in production support workflow and version 0.7 release, see [Phase 8](phase-8-conversations-crm-analytics.md).

## Standalone demo

Run `npm run build -w @blue-lines/widget`, then `npm run demo -w @blue-lines/widget` and visit `http://127.0.0.1:4176`. You can also open `apps/widget/dist/index.html` directly. The demo contains three independent assistants for English, Urdu, and Roman Urdu. All responses are synthetic. It needs neither Supabase nor OpenAI and uses no credits.

Use the launcher and suggestions. Stop a long reply, open another assistant, reset a conversation, and open Support to preview the consent form. The demo source links are examples. The standalone demo uses synthetic replies and does not store leads. For a configured business, a consented support form can open an email draft in the visitor's own mail client. Nothing is submitted to this API or added to chat history. WhatsApp and email links use the published contact details only.

## Installation for private development

1. Use a disposable Supabase development project. Apply the incremental migration `202611290002_widget_development.sql` after the earlier migrations and run `npm run test:db` with its designated test URL. For an approved production release, follow the [deployment runbook](vercel-render-deployment.md).
2. Build the widget. Set backend `WIDGET_DEV_ENABLED=true` with `NODE_ENV=development`. Supply a fresh 32-byte hex `WIDGET_SESSION_SIGNING_KEY` and the **development** `SUPABASE_CHAT_RPC_SERVICE_KEY`. The backend binds to loopback. Set `WIDGET_DEV_ORIGINS` to the exact permitted page origins, for example a local test hostname and port. The hostname must also be in the published chatbot's allowed domains. Do not trust proxy headers or expose this loopback listener through public ingress.
3. Keep `WIDGET_DEV_LIVE=false` for mock integration testing. Published configuration and transcripts still use the disposable database. Using the standalone demo avoids even that requirement. The existing live AI and ingestion gates remain off by default.
4. In **Chatbots → Deployment**, publish the draft and copy the generated async snippet to a private development page with one of the allowed origins. The snippet includes only the public widget ID and asset URL. Publication saves a snapshot and does not establish installation. Chat uses the API origin that serves the script.

The build emits `dist/widget.js`, a standalone `dist/index.html`, and a manifest with size and SRI digest. The development API serves `/widget/assets/0.9.0/widget.js` with immutable caching, a cross-origin resource header, and CORS for approved site origins. Bump the version in the widget package and shared asset contract before serving different bytes from a versioned URL. The script fetches configuration when the visitor first opens the launcher. The launcher starts in the default theme. Host CSP must permit the widget script and API connection, the Shadow DOM style element, and data-URL PNG assets if used. A script nonce is forwarded to the Shadow DOM stylesheet. Phase 7 adds an installable WordPress wrapper for this same widget. See [WordPress installation and private testing](../integrations/wordpress/README.md).

## API and trust boundaries

Development routes are absent by default and cannot be mounted by the production app. The exact environment origin allowlist is checked before body parsing. Initialization also checks the published hostname allowlist. Origin and the public widget ID authorize only initiation of a new anonymous session. Subsequent access requires a signed, expiring bearer token that is checked against persistent chatbot, website, tenant, origin, mode, and published revision. The browser stores the token in session storage when available. Existing sessions lose access on expiry, disable, publication of a new revision, or reset.

| Method and path | Purpose |
| --- | --- |
| POST `/widget/v1/connection` | Check a published chatbot for the allowed origin and return its public ID, widget version, and mock/live mode. The read-only probe creates no visitor session or quota hold. |
| POST `/widget/v1/init` | Open a visitor session for `{botId}`, return the validated public widget settings and signed token |
| GET `/widget/v1/session` | Restore the authenticated visitor's bounded transcript and widget settings |
| DELETE `/widget/v1/session` | Close the visitor session. The opt-in support runtime retains the staff transcript. |
| POST `/widget/v1/messages` | Stream a reply for `{message, requestId?}` on the active session |

Initialization and session responses are no-store. Requests are capped at 8 KB. The server bounds message input, history and streaming time. Client cancellation aborts the provider request. The widget uses DOM text nodes and a limited Markdown renderer with HTTPS link checks. Product card rendering accepts only bounded structured fields.

## Catalog and delivery update

1. Verify the [quota policy](ai-quota.md), back up the database and apply [the catalog and delivery migration](../supabase/migrations/202612270002_widget_catalog_and_delivery.sql) after approval. It adds session-scoped delivery keys and updates the public catalog query. Existing catalog and knowledge data can be used directly.
2. Deploy the API with the built widget assets, including archived 0.8.0. Verify the approved origin, active store assignment, public shopping flag and card setting. Existing installations receive the server-side routing and catalog changes.
3. For the page button, delivery keys and error references, update manual snippets to widget 0.9.0 or install the [WordPress 0.4.0 package](../integrations/wordpress/blue-lines-ai-chat.zip). Verify the connection and asset integrity before turning on the new embed.

Try “List all products”, “Show me products under $20”, “Show me products in the Electronics category”, “SKU ABC-123” and “List in stock products sorted by price low to high page 2”. Each page has up to three eligible candidates. The API rechecks current public prices and availability and can return fewer cards. A page can be requested by number through page 500. Sorting uses the synchronized catalog for page boundaries and refreshed values within each page. Store settings govern cards, stock visibility and cart actions.

The widget reuses a delivery UUID for a manual retry of the same failed submission. The database checks the key under the existing session and quota locks before writing a message or reservation. A duplicate returns HTTP 409 with `duplicate_message` and the widget refreshes history. Older clients without keys have a 90-second safeguard for the last failed AI message. A separate submission with a new key is a new turn.

Use the API-generated request ID shown with an error to find the corresponding `Chat request failed` log. The log records the stage, safe code and available status. An SSE error can occur after HTTP 200 has started. Check preflight, embedding, search, context, provider, stream, support guard, settlement or recovery as indicated. A quota denial before streaming returns HTTP 429. Review the [quota guide](ai-quota.md) for retry timing and unsettled charges.

Supabase RPCs for visitor data are service-only. The database enforces per-IP and per-bot request rates across instances using HMAC fingerprints and atomic counters, plus the existing shared token reservation lock and ledger. Mock API traffic also exercises the reservation and usage controls, with zero provider-token use. Short-lived transcripts can be removed by resetting a session. The bounded `widget_prune()` maintenance RPC can purge expired session data and old counters in the disposable database. Run it through trusted development administration if retaining the test environment.

Approved live integration would require an explicit `WIDGET_DEV_LIVE=true` in addition to the existing approved development AI configuration. The widget reuses the streaming service and, when RAG is enabled, retrieves only the assigned chatbot's **published** knowledge selection. The retrieval input and private AI settings stay server-side. Retrieval and extra context use the published chatbot’s chat allowance. Configure the [database quota policy](ai-quota.md) before running the widget API. Unknown usage does not refund a reservation. Validate these SQL boundaries, egress, ratios, and model behavior on disposable fixtures before approving live traffic.

After building, run `npm run test:demo -w @blue-lines/widget` for a DOM fixture check of the actual bundle. This check exercises offline boot, duplicate suppression, separate transcripts, mock replies, citations, and RTL without launching a browser.

## Pending acceptance

Verify the installed demo and integration in a real mobile browser, including WordPress theme isolation, CSP, keyboard focus and reduced motion. Run the rollback-based PostgreSQL suites for session scope, published configuration isolation, quotas, and RLS. Earlier live identity, private AI, and Storage verification remains pending. No production migration, deployment, or live AI call was performed.
