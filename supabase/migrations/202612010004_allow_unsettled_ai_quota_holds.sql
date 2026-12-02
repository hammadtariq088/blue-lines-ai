-- A pending reservation has no actual usage yet. NULL also represents unknown
-- usage after finalization, when the full reservation remains accounted.
alter table private.chat_test_turns
    drop constraint chat_test_turns_check,
    add constraint chat_test_turns_actual_tokens_settlement_check
        check (actual_tokens is null or (actual_tokens >= 0 and status <> 'pending'));
