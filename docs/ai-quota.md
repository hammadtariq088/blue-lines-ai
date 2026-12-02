# Private AI usage and quota settlement

## Why a small message can be denied

The previous `chat_test_begin` rejected a request when today's sum of `reserved_tokens` plus the new estimate exceeded the chatbot's saved `configuration.internalChat.dailyTokens` or the worker's `OPENAI_DAILY_TOKEN_BUDGET`. The sum included completed PDF ingestion, query embeddings, RAG context, and chat. Finalization saved reported usage in `usage_logs` but left the full estimates in the admission sum. The database could therefore enforce the configured cap while overcounting work that had already completed.

The project cap in the reported environment is 100,000 tokens. The builder default is 100,000, and the actual chatbot cap is the saved configuration. For `hello` with empty history and an output cap of 1,024, the old hold was `2 × (3,079 + settings_bytes + website_name_bytes)`. The updated hold is `3,079 + settings_bytes + website_name_bytes`. The fixed 2,048 allowance covers the system policy and request serialization. The bot configuration and business name add their UTF-8 bytes. The last ten user and assistant messages contribute their serialized JSON bytes, with message text truncated to 2,000 characters each. Empty history contributes two bytes.

When retrieval is enabled and a ready corpus is present, the query embedding reserves `UTF-8 bytes + 32` for one attempt, or 37 for `hello`. It previously reserved 74. Retrieved text adds a linked context hold of `reference instructions and serialized input bytes + 256`, previously doubled. Actual embedding and chat usage come from their provider reports. The model reports chat input including the RAG context.

## Accounting and access

Migration `202612010003_ai_quota_settlement.sql` leaves the original hold in the ledger and records verified terminal usage alongside it. The quota checks sum one charge per reservation. Pending holds count at their full estimate, including across midnight while unresolved. Finalized holds with missing or unverifiable usage retain their estimates. Verified chat settlement accounts for linked RAG context through the parent’s provider usage. Chat and embedding SDK calls use a single attempt. The reservation and settlement RPCs share an advisory lock. Finalized charges are attributed to the UTC day of the reservation.

Historical usage logs do not link reliably to turns, and older retrying clients could report usage for only the last attempt. Existing holds remain charged conservatively for their reservation day. The dashboard’s verified usage and estimated cost show values settled by the new accounting. The SQL below also shows separately recorded legacy usage logs. A failed status write can leave a pending hold unresolved.

Open **Chatbots**, select a saved chatbot, then open its private test area for **AI Usage and Limits**. Organization owners and administrators with access to the chatbot can see its balances and the configured project cap. Platform administrators with that same private access can also see aggregate project balances, including remaining tokens and cost. Rate and conversation limits have distinct messages. Quota denials report the requested amount, authorized balances, and the next UTC reset.

## Read-only diagnosis

Run the queries on the designated development database through an authorized SQL connection. Replace `THREAD_UUID` with the private conversation ID. On the original schema this query shows the saved budget and the charges used for the previous admission check. Set 100,000 to the effective backend project cap if it differs.

```sql
begin read only;

with target as (
    select c.chatbot_id, b.organization_id,
           (b.configuration->'internalChat'->>'dailyTokens')::integer as chatbot_budget,
           100000::integer as project_budget, date_trunc('day', now(), 'UTC') as day_start
    from public.conversations c
    join public.chatbots b on b.id = c.chatbot_id and b.organization_id = c.organization_id
    where c.id = 'THREAD_UUID'::uuid and c.internal_user_id is not null
)
select target.chatbot_budget, target.project_budget, charges.*, reported.*,
       greatest(0, chatbot_budget - chatbot_reserved) as chatbot_remaining,
       greatest(0, project_budget - project_reserved) as project_remaining
from target
cross join lateral (
    select coalesce(sum(t.reserved_tokens), 0) as project_reserved,
           coalesce(sum(t.reserved_tokens) filter (where t.chatbot_id = target.chatbot_id), 0) as chatbot_reserved,
           coalesce(sum(t.reserved_tokens) filter (where t.status = 'pending'), 0) as project_pending,
           coalesce(sum(t.reserved_tokens) filter (
               where t.status = 'pending' and t.chatbot_id = target.chatbot_id), 0) as chatbot_pending
    from private.chat_test_turns t where t.created_at >= target.day_start
) charges
cross join lateral (
    select coalesce(sum(u.quantity), 0) as project_reported_usage,
           coalesce(sum(u.quantity) filter (where u.organization_id = target.organization_id
               and u.metadata->>'chatbotId' = target.chatbot_id::text), 0) as chatbot_reported_usage
    from public.usage_logs u
    where u.created_at >= target.day_start and u.event_type in ('internal_embedding', 'internal_chat', 'development_widget')
) reported;

rollback;
```

After applying migration `202612010003`, use the following query. Set the two numeric values to the backend’s effective environment. The query also reconstructs the previous formula from the currently saved configuration and transcript. Use the exact failure-time inputs if inspecting a historical turn.

```sql
begin read only;

with inputs as (
    select 'THREAD_UUID'::uuid as thread, 100000::integer as project_budget,
           1024::integer as output_cap, 'hello'::text as message,
           date_trunc('day', now(), 'UTC') as day_start
), scoped as (
    select i.*, b.id as chatbot, b.organization_id,
           (b.configuration->'internalChat'->>'dailyTokens')::integer as chatbot_budget,
           octet_length((b.configuration->'internalChat')::text) as settings_bytes,
           octet_length(w.name) as website_name_bytes,
           octet_length(h.history::text) as history_bytes
    from inputs i
    join public.conversations c on c.id = i.thread and c.internal_user_id is not null
    join public.chatbots b on b.id = c.chatbot_id and b.organization_id = c.organization_id
    join public.websites w on w.id = b.website_id and w.organization_id = b.organization_id
    cross join lateral (
        select coalesce(jsonb_agg(jsonb_build_object('role', m.role, 'content', m.content)
                         order by m.created_at, m.id), '[]'::jsonb) as history
        from (
            select id, created_at, role, left(content, 2000) as content
            from public.messages
            where organization_id = c.organization_id and conversation_id = c.id
              and role in ('user', 'assistant')
            order by created_at desc, id desc
            limit 10
        ) m
    ) h
), estimate as (
    select s.*, 2048 + settings_bytes + website_name_bytes + history_bytes
                    + octet_length(message) + output_cap as new_hold
    from scoped s
)
select e.chatbot_budget, e.project_budget,
       2048 as policy_and_serialization_allowance, e.settings_bytes, e.website_name_bytes,
       e.history_bytes, e.output_cap, e.new_hold * 2 as old_chat_hold, e.new_hold as chat_hold,
       octet_length(e.message) + 32 as query_embedding_hold_if_needed,
       q.project_pending, q.chatbot_pending, q.project_actual, q.chatbot_actual,
       q.project_accounted - q.project_pending as project_finalized_charge,
       q.chatbot_accounted - q.chatbot_pending as chatbot_finalized_charge,
       greatest(0, e.project_budget - q.project_accounted) as project_remaining,
       greatest(0, e.chatbot_budget - q.chatbot_accounted) as chatbot_remaining,
       q.project_accounted + e.new_hold > e.project_budget as project_denies_chat,
       q.chatbot_accounted + e.new_hold > e.chatbot_budget as chatbot_denies_chat,
       q.project_cost, q.chatbot_cost, e.day_start + interval '24 hours' as resets_at,
       logs.project_reported_usage_including_legacy, logs.chatbot_reported_usage_including_legacy
from estimate e
cross join lateral private.ai_quota_totals(e.chatbot, e.day_start) q
cross join lateral (
    select coalesce(sum(u.quantity), 0) as project_reported_usage_including_legacy,
           coalesce(sum(u.quantity) filter (where u.organization_id = e.organization_id
                  and u.metadata->>'chatbotId' = e.chatbot::text), 0) as chatbot_reported_usage_including_legacy
    from public.usage_logs u
    where u.created_at >= e.day_start and u.event_type in ('internal_embedding', 'internal_chat', 'development_widget')
) logs;

rollback;
```

The reported usage columns are for comparison. The admission charge already includes settled usage. RAG can need additional capacity after the base chat reservation has been accepted.

## Reservation constraint error

SQLSTATE `23514` from `public.chat_test_begin` with constraint `chat_test_turns_check` points to the settlement check added by migration `202612010003`. That check used `actual_tokens >= 0 AND status <> 'pending'`. A new reservation correctly has a positive `reserved_tokens`, `status = 'pending'`, and `actual_tokens IS NULL`. PostgreSQL evaluates the old check as false for that row. This also affects other paths that create pending holds.

Migration `202612010004_allow_unsettled_ai_quota_holds.sql` replaces the check with one that permits absent usage and requires recorded usage to be nonnegative and terminal. The original positive reservation, status, operation, cost, and context parent checks still apply. The server logs the SQLSTATE, RPC, safe stage, and recognized constraint name. Database row details stay out of the log and API response.

Use this read-only catalog query to verify the replacement. Expect `chat_test_turns_actual_tokens_settlement_check` in place of `chat_test_turns_check`. The context parent check has its own name and remains present.

```sql
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'private.chat_test_turns'::regclass and contype = 'c'
order by conname;
```

## Verify and retry in development

Apply migrations through `202612010004` to a disposable local stack with `supabase migration up --local`. Set `TEST_DATABASE_URL` privately and run `npm run test:db`. The PostgreSQL fixtures use synthetic embedding usage and roll back. Deploy the matching migration and backend against the designated development project only after verification. A begin-stage constraint failure rolls back the message and reservation. After the catalog and quota checks pass, resend the message once in the existing test conversation. The original Ready knowledge source can be reused.

For a daily budget denial, wait for the UTC reset and verify any pending holds. For a rate denial, wait for the reported time. For a full conversation, start a new test.
