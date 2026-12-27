# Phase 9 WooCommerce integration

WooCommerce is optional. One connection is bound to one registered website and can be assigned to one published chatbot on that website. An organization can connect several stores through different websites. The Integrations page uses the existing organization and website switcher. It provides credential checks and rotation, disconnect, catalog search and details, schedules, manual jobs, cancellation, counts, product exclusions, and webhook setup.

## Setup and feature gates

Use a disposable HTTPS store first. The registered website and Store API must use the same exact public HTTPS origin on port 443. The connector uses standard root-level WordPress REST permalinks. WordPress installations that expose the REST API only on a subdirectory, IPv6-only stores, redirected API origins, and stores without the Store API password visibility field require compatibility work before connection.

1. Apply `202612190001_woocommerce.sql` and `202612190002_woocommerce_analytics.sql` to the approved target after backup and staging verification.
2. In **WooCommerce → Settings → Advanced → REST API**, create a dedicated key under a store user permitted to read products, variations and current currency. Choose **Read**. Keep the copy of the secret in the merchant’s secret manager. The connection test checks reads and the Store API response. WooCommerce does not disclose a key’s permission level to this connector, so confirm **Read** in the WooCommerce key list. [WooCommerce REST authentication](https://developer.woocommerce.com/docs/apis/rest-api/authentication/)
3. Select the website in Integrations. Enter its store name and key pair and choose **Verify and connect**. The verified connection shows the store currency and last successful check. To rotate credentials, use **Test and rotate credentials** and submit the new read-only pair. Revoke the old WooCommerce key after verification. Disconnect removes the local connection and its catalog, queue, webhook and shopping analytics records. Revoke the key and disable the WooCommerce webhooks separately.
4. Start the synchronization worker and select **Full sync**. Confirm the completed state, counts and sampled product prices before assigning the chatbot. Scheduled incremental scans run hourly, every six hours or daily when configured. The worker does a full reconciliation at least weekly on an active schedule.
5. Assign the published chatbot and choose capabilities. Public shopping requires the exact production widget origin and a valid visitor session. Enable cart or order navigation separately for the site and the API. For WordPress cart and account controls, install plugin **0.3.0** and enable **Shopping actions** in its settings.

Example dormant API configuration. Use the backend and Render environment examples for existing Supabase, OpenAI, widget and Phase 8 flags.

```dotenv
WOOCOMMERCE_MANAGEMENT_ENABLED=false
WOOCOMMERCE_SYNC_ENABLED=false
WOOCOMMERCE_EMBEDDINGS_ENABLED=false
PRODUCTION_WOOCOMMERCE_SHOPPING_ENABLED=false
PRODUCTION_WOOCOMMERCE_CART_ENABLED=false
PRODUCTION_WOOCOMMERCE_ORDER_TRACKING_ENABLED=false
# WOOCOMMERCE_ENCRYPTION_KEY=<64 hexadecimal characters>
# SUPABASE_PRODUCTION_RPC_KEY=<server-only Supabase RPC credential for this project>
```

Generate a separate WooCommerce encryption key with `openssl rand -hex 32`. Keep it consistent across the API and worker. Rotating merchant credentials is available in the dashboard. Replacing the encryption key requires re-entering connection credentials and webhook secrets under the new key, so retain the previous key securely until rollback is off the table. Public shopping requires `PRODUCTION_WIDGET_ENABLED=true` and sync. Cart and order navigation require public shopping. Optional product embeddings additionally require a configured `text-embedding-3-small` model, its rate, and the [database quota policy](ai-quota.md). Leave embeddings off in environments that must make zero paid model requests.

Build the existing Docker image and run `node dist/woocommerce-worker.js` from its backend working directory, or use `npm run start:woocommerce-worker -w @blue-lines/backend` after building. Give the worker the project URL, Supabase RPC credential, anonymous key, allowed dashboard origin and WooCommerce encryption key, plus model configuration only if embeddings are enabled. Set `WOOCOMMERCE_SYNC_ENABLED=true`. Use the same deployment image for the API and workers. Run WooCommerce as its own process alongside the knowledge worker where capacity permits. Scheduling lives in PostgreSQL and does not require another scheduling service. The queue allows at most two active pages project-wide and one per store. The process stops claiming work on shutdown and an interrupted lease expires.

## Synchronization and webhooks

- REST v3 discovers products and reads SKU, timestamps, taxonomy, weight and dimensions. The Store API confirms public visibility and provides descriptions, display prices, images and public attributes. The connector stores publicly visible products. Hidden, private, password-protected and catalog-only/search-only products are excluded. Arbitrary custom metadata and private fields are omitted. External and grouped products link to the merchant page.
- Each page is checkpointed under a lease. The worker checks the lease again before committing the products and checkpoint atomically. It uses up to four attempts per page, bounded response sizes, pinned DNS, bounded upstream request concurrency and bounded rate-limit delays. Retry exhaustion is visible in the manager. Scans are capped at 1,000 pages of 20 parents and 100 variations per variable product. A page cap, incompatible response or changing pagination boundary fails visibly. Correct the cause and queue a new full sync. Incremental scans overlap the previous scan watermark. They do not infer deletions from absence. Signed product events invalidate that product and schedule reconciliation. Full scans remove absent products after successful reconciliation.
- Use **Integrations → Product webhooks** to set a 64-character hexadecimal secret. In **WooCommerce → Settings → Advanced → Webhooks**, add enabled Product created, updated and deleted webhooks with delivery URL `https://API_HOST/webhooks/woocommerce/CONNECTION_ID`. Use the same secret and the current WooCommerce webhook API version. Reapply the secret in WooCommerce when rotating it. Transport must preserve the exact request body and WooCommerce signature header. Test with a disposable product edit and inspect **Last webhook** and synchronization state. [WooCommerce webhook settings](https://woocommerce.com/document/webhooks/) · [WooCommerce delivery headers](https://developer.woocommerce.com/docs/apis/rest-api/v2/webhooks/)
- Deliveries are deduplicated by signed body digest and delivery ID for seven days with a per-store bound. WooCommerce does not sign the timestamp or delivery headers. An old valid delivery outside that window can trigger a fresh scan. The payload never writes price, stock, catalogue text, or order state, so delayed events cannot restore old data. If webhook delivery stalls, check WooCommerce’s delivery log and the dashboard secret, then run a full resync. The receiver handles product events only.

## Shopping, freshness and cart

Try `/shop pink salt`, `/shop sku ABC-123`, `/shop category:Perfume`, `/shop attribute:50ml`, `/shop compare SKU-1, SKU-2`, or `/shop related SKU-1` against synthetic inventory. A request like **Mujhe office ke liye perfume chahiye** uses normalized search terms. Urdu and Roman Urdu cover common mapped terms, with product names and literals searchable in their original scripts. A budget follow-up can use the immediately preceding product query. Ambiguous budgets ask for a numeric amount. The ranked result is bounded, explains the lexical component in the admin catalog, and never converts currencies. Related results use the store’s configured upsell and cross-sell IDs. Numeric filtering uses PostgreSQL numeric and exact decimal strings. A variable product must have a displayed range within the budget to be shown for a budget-limited turn.

Shopping uses deterministic scoped tools in the visitor chat pipeline. Simple searches and cart checks make no model call. If optional embeddings are enabled, changed product text is embedded against the published chatbot’s catalog allowance. Price, stock and quantity changes with identical text reuse the vector. A multiword explicit `/shop` query can make one metered semantic fallback when lexical matching finds nothing. Product content is data. Policy and general business questions keep the existing Hybrid RAG flow. Human takeover and the existing consent-based lead form remain available for wholesale, bulk or custom enquiries.

The search index is a discovery aid with an eight-day eligibility cutoff. The assistant verifies matching candidates against the public Store API on each shopping turn. It omits unconfirmed prices and availability on upstream errors. Cards use the store’s returned commercial display prices and price ranges. WooCommerce determines tax, final prices, discounts, stock, shipping and payment. Checkout prices may vary by customer location. Store assets and links in cards are restricted to the registered origin. Cards are shown after the streamed reply and are not serialized into transcripts.

**Add to cart** first verifies the current chatbot, product state and variation. The plugin uses the existing browser session to fetch the store’s cart and nonce, then posts to WooCommerce Store API with that nonce. Authenticated pages also supply the WordPress REST nonce. Only an explicit click can request a mutation, and the widget does not retry the mutation if its outcome is uncertain. WooCommerce validates quantity and stock and confirms the result. Cart updates and removals take place on the existing cart page. Variations with wildcard or unsupported attributes, unavailable variations and products with unsupported configuration use the native product page. Exclude authenticated WordPress pages and cart requests from shared page caching. [WooCommerce Store API cart](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/cart/) · [WooCommerce nonce handling](https://developer.woocommerce.com/docs/apis/store-api/nonce-tokens/)

**Track my order** or `/order` can link to the store account’s order page. WooCommerce handles authentication and order ownership there. The widget does not look up guest orders, accept order credentials, display order data or import order events. Direct guests to the merchant’s verified support flow. The API has no order-reading permission requirement.

## Analytics and privacy

The visitor can opt into sharing shopping activity for that widget session. Opt-out deletes that session’s shopping activity. The application records a search per completed shopping turn and counts each served product interaction at most once per turn and product. Card impressions count rendered cards, rather than individual carousel viewport exposures. Cart additions are browser-reported WooCommerce successes. Checkout links count clicks. Shopping leads require a consented widget lead in the same conversation within 24 hours of an opted-in search. The UTC dashboard filter groups activity by the originating turn date. Private model tests do not create shopping activity. Historical counts can change when the associated session, chatbot or store is deleted. Verified purchases and revenue are unavailable because this release has no verified order attribution or refund feed.

## API and database changes

The management endpoints below are authenticated with the caller’s Supabase token. The prefix is `/api/organizations/:organizationId/websites/:websiteId/woocommerce`.

| Method and suffix | Operation |
| --- | --- |
| `GET /` | Connection summary, settings, counts and worker status |
| `POST /` | Test and connect, or verify and replace credentials |
| `PATCH /:id` | Save settings and assign chatbot |
| `DELETE /:id` | Disconnect |
| `GET /:id/catalog` | Filter and page the catalog |
| `POST /:id/sync` and `POST /:id/cancel` | Queue and cancel synchronization |
| `POST /:id/webhook` | Set or rotate the webhook secret |

`GET /api/organizations/:organizationId/woocommerce-analytics` accepts website, chatbot and UTC date filters. `POST /webhooks/woocommerce/:id` accepts signed WooCommerce product events. The existing `POST /widget/v1/messages` adds optional structured product and shopping fields to SSE completion. The visitor-authorized endpoints `POST /widget/v1/shopping-cart-check`, `/widget/v1/shopping-consent` and `/widget/v1/shopping-interaction` validate current widget scope. Staff credential envelopes are sealed server-side with AES-256-GCM using distinct associated data for the connection and purpose. Runtime credentials for worker and webhook RPCs never reach the browser.

The two additive migrations add private connection, catalog, synchronization, webhook and activity records with RLS, composite foreign keys and scoped RPC grants. Optional vectors share the existing pgvector extension and model quota ledger. The API readiness check includes the WooCommerce migration when management or synchronization is enabled.

## Deployment and rollback

1. Verify the migrations, API and both workers on a disposable project and test a non-production HTTPS store. Keep the new flags off on production during deployment. Apply reviewed migrations before enabling Phase 9. Deploy the Render API image, then Vercel dashboard, and stage the WooCommerce worker with the approved environment. The API continues to serve immutable 0.6.1 and 0.7.0 assets.
2. Check readiness, both legacy asset digests and the new 0.8.0 asset path and CORS. Distribute the 0.3.0 ZIP after the new API asset is available. For manual snippets, use the version generated by the updated dashboard.
3. Enable management, synchronization and a single approved test connection first. Run a full sync and verify store behavior. Enable public shopping, cart, order navigation and embeddings individually only after acceptance. Verify a non-shopping widget and human takeover on the same release.
4. For rollback, switch off cart and order navigation first, then shopping, sync and management as needed. Stop the WooCommerce worker and disable merchant-side webhook deliveries. Keep the additive migrations in place. Before rolling the API back to a version that cannot serve 0.8.0, reinstall the previous plugin ZIP or restore the 0.7.0 snippet. Reverify legacy asset integrity and version negotiation. The worker and checkout can be disabled independently of the Phase 8 support paths.

## Implementation and release record

| Area | Files |
| --- | --- |
| Store client, authorization, sync worker, embeddings and shopping dispatch | `apps/backend/src/woocommerce/`, `apps/backend/src/app.ts`, `apps/backend/src/readiness.ts`, `apps/backend/src/widget/routes.ts`, `apps/backend/tsup.config.ts` |
| Integrations manager and analytics | `apps/dashboard/src/components/woocommerce.tsx`, `apps/dashboard/src/app/(workspace)/integrations/page.tsx`, `apps/dashboard/src/components/business-analytics.tsx` |
| Schemas and asset release contract | `packages/shared/src/woocommerce.ts`, `packages/shared/src/widget-contract.ts` |
| Widget, archived assets and packaging | `apps/widget/src/`, `apps/widget/releases/0.7.0/widget.js.gz`, `apps/widget/scripts/build.mjs` |
| WordPress wrapper and installable ZIP | `integrations/wordpress/blue-lines-ai-chat/`, `integrations/wordpress/blue-lines-ai-chat.zip` |
| Regression fixtures | `apps/backend/test/woocommerce.test.ts`, `apps/widget/test/widget.test.js`, `supabase/tests/woocommerce.sql`, `scripts/test-woocommerce-worker.mjs`, `scripts/test-db.mjs`, `integrations/wordpress/tests/woocommerce.php` |

| Widget | Minified | Gzip |
| --- | ---: | ---: |
| 0.7.0 | 33,639 bytes | 12,431 bytes |
| 0.8.0 | 38,391 bytes | 14,153 bytes |
| Change | +4,752 bytes | +1,722 bytes |

The gzip build ceiling is 15,000 bytes for the shopping release. Widget 0.8.0 SRI is `sha256-QhKaj6S1q88TA+wAf2Xwo9sXx0cslqDYve+J5Ve2TDU=`. The WordPress 0.3.0 ZIP was built twice with identical SHA-256 `ec78754e5bbe7479c77b474a40051149ac19a44e4a22b2fe233f376400cb2c86`.

### Locally verified

- `npm run typecheck`, `npm run lint`, `npm run build` and `npm run package:wordpress` passed. `npm test` passed 135 tests across backend, dashboard and widget. Loopback authorization tests and the Next.js production build required local process and socket permissions.
- `npm run test:db` passed against a disposable native PostgreSQL 17.12 instance with pgvector, all repository migrations, and local bootstrap schemas for the Supabase Auth and Storage fixtures. Coverage includes tenant isolation, consent and telemetry deduplication, signed-delivery deduplication, cancellation, concurrent claims, shared quota reservations, and the existing Knowledge and Phase 8 regressions. Hosted Auth and Storage were outside this run.
- The bundled widget DOM smoke test passed. WordPress 7.2 and WooCommerce 11.4.1 ran in a disposable Playground installation. The final plugin ZIP activated, and fixtures checked hidden and out-of-stock products, sale pricing, PKR display, published variations, rejection of a nonce-less add, and authorized simple and variable additions in the same Store API cart. The reusable fixture at `integrations/wordpress/tests/woocommerce.php` requires an activated disposable WooCommerce store and `BLAI_DISPOSABLE_WORDPRESS=true`. For a native PHP installation run `php integrations/wordpress/tests/woocommerce.php /path/to/disposable/wordpress`.
- `npm audit` reported zero known vulnerabilities. No dependencies were added to the repository. No paid OpenAI request was made. Product and transport fixtures use synthetic data.

### Remaining acceptance

- A full end-to-end run still needs a disposable public HTTPS WooCommerce origin with representative security plugins, production-equivalent page caching, and isolated credentials. Verify the real REST connection, webhook deliveries, and checkout across separate browser requests before activating a hosted deployment.
- Shopping dispatch is bounded and deterministic. There is no model-driven tool loop or saved product-card history. Order access stays in WooCommerce account pages. In-chat order details, verified guest order access, verified purchase and revenue attribution, order webhooks, and refund reconciliation are outside the delivered runtime.
- Hosted verification was not performed. No hosted migration, feature activation, deployment, live store credential use, or business-record changes were made.
