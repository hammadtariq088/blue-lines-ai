# AI quotas and settlement

The chatbot builder’s Deployment tab sets the daily chat allowance, daily knowledge indexing allowance, daily catalog embedding allowance and monthly USD limit. Existing `dailyTokens` values continue to govern chat. Blank new fields inherit the operator defaults. A saved draft controls private testing and knowledge ingestion. Publishing sets the limits for visitor chat and catalog sync. Draft and published traffic share the same chatbot ledger. Each operation checks its applicable snapshot against that ledger.

| Activity | Daily allowance |
| --- | --- |
| Private and widget replies, RAG context, retrieval and product search queries | `dailyTokens` |
| Knowledge job embedding batches | `knowledgeDailyTokens` |
| WooCommerce product embedding batches | `catalogDailyTokens` |

Each chatbot’s `monthlyUsd` covers all three activities. The emergency cap covers every tenant, including usage retained after deletion. Days and calendar months use UTC. The rolling 12 embedding requests per minute still applies across categories for each chatbot. Chat, session and IP rate controls continue to apply.

## Deployment

1. On a fresh disposable Supabase stack, run `supabase start` and `supabase db reset --local --no-seed`. Set `TEST_DATABASE_URL` privately to its direct PostgreSQL connection. Run `npm run test:db`. The suite installs and removes a temporary pricing policy and requires an empty policy table. Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`.
2. After approval, verify the target and migration history, back up the database, pause paid routes and drain both workers. Apply pending migrations in order through [202612270001_independent_ai_quotas.sql](../supabase/migrations/202612270001_independent_ai_quotas.sql). Reload the PostgREST schema cache if needed. Keep the existing feature gates off during configuration.
3. Using trusted SQL administration, insert the one policy row. Replace **all example values** with approved prices and limits. Prices are USD per million tokens. Match the configured OpenAI models and rate variables on every instance. Use conservative prices if several models share the project. Missing policy blocks admissions with `ai_policy_missing`.

```sql
begin;
select pg_advisory_xact_lock(hashtextextended('blue-lines-private-chat-budget',0));
insert into private.ai_policy(input_rate,output_rate,embedding_rate,
    emergency_monthly_usd,default_monthly_usd,default_knowledge_tokens,default_catalog_tokens)
values (1, 2, 0.10, 500, 25, 100000, 100000);
commit;
```

4. For later changes, update the singleton under the same transaction lock. Existing holds keep their captured prices. Check the policy and reconcile outstanding holds before changing models. Remove `OPENAI_DAILY_TOKEN_BUDGET` from API and worker settings. Older RPC clients may still pass the integer argument. The new admission logic ignores it.
5. Deploy the API and workers before the dashboard. Verify the three balances with an authorized test account, check the published settings and try a deterministic greeting with a mock provider. Check cross-tenant denial and the monthly limit on staging. Restore only approved feature flags. For rollback, pause traffic and restore the previous matching application and database versions under the approved recovery plan. Preserve and reconcile any ledger entries created since the backup.

## Settlement and investigation

The original hold remains in `reserved_tokens`. A pending reservation counts at its full estimate across resets. A verified single-attempt report replaces the estimate, even when the answer or vectors are unusable. The parent’s input usage includes linked context, so verified settlement zeros that context charge. A query embedding has its own provider call and charge. Deterministic replies and cancellations before dispatch can settle at zero.

The earlier widget path reserved two attempts for one SDK call. Large UTF-8 estimates, missing terminal events, cancelled sessions and failed writes can also produce large finalized charges. The new widget reserves once. Failed publication can recover metering without writing a reply. The dashboard distinguishes verified tokens, pending holds, and finalized unknown usage. A large finalized estimate alone cannot establish actual provider consumption.

USD holds use the higher applicable rate for chat and the input rate for context or embeddings. Settlement uses the captured rates and verified input/output counts. These are admission estimates. Provider invoices can differ due to discounts, service tiers or actual usage above a hold. Legacy embeddings lack reliable source tags. They appear as unclassified and count against chat for their original admission window. Legacy rows without usable costs use the highest configured rate.

Inspect a scoped ledger using a trusted connection. Replace the two UUIDs before running.

```sql
select id, created_at, bucket, operation, status, parent_turn_id, reserved_tokens,
       actual_tokens, accounted, reserved_usd, estimated_usd, charged_usd, stale_at
from private.ai_charges
where organization_id = 'TENANT_UUID' and chatbot_id = 'BOT_UUID'
order by created_at desc;
```

After checking active requests, run `select private.ai_mark_stale();` through trusted SQL administration. It marks pending work older than one hour as timed out. The full estimate stays in history and counts in the current windows through their next resets. Repeating the sweep is safe. Keep unknown charges unless you can independently match the complete provider usage, including all attempts, to that reservation. For a proven non-dispatch, use zero tokens. For legacy rows without price snapshots, include verified `estimatedUsd`. Use an opaque audit reference and reconcile the parent only.

```sql
select private.ai_reconcile('TENANT_UUID','BOT_UUID','RESERVATION_UUID',
    '{"inputTokens":120,"outputTokens":30}'::jsonb,'audit-123');
```

For embeddings supply only `inputTokens` and any required legacy cost. Already settled rows, pending rows, linked context and mismatched tenants are rejected. Avoid inferring individual charges from aggregate provider totals.

## Error handling

Quota responses use HTTP 429 with `error.details.code`, or SSE `error` with `details` after streaming starts. Budget codes are `ai_chat_daily_tokens`, `ai_knowledge_daily_tokens`, `ai_catalog_daily_tokens`, `ai_chatbot_monthly_usd` and `ai_emergency_monthly_usd`. Rate codes include `chat_test_rate_limit`, `widget_rate` and `knowledge_embedding_rate_exhausted`. A missing policy returns 503 before streaming.

When a reset can help, `retryAt` gives the UTC boundary and `retryAfterSeconds` gives the wait. HTTP responses also carry `Retry-After`. Pending work can still consume capacity at reset. If the request alone exceeds the limit, reduce its size or review the configuration. A full conversation requires a new thread. Knowledge jobs surface the denial in the job status. Catalog sync retains lexical search and reports skipped embedding work in worker diagnostics.
