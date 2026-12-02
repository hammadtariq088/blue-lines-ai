const stages = new Map([
    ['chat_test_begin', 'chat-reservation'],
    ['chat_test_finish', 'chat-settlement'],
    ['chat_test_reserve_context', 'context-reservation'],
    ['knowledge_reserve', 'knowledge-reservation'],
    ['knowledge_embed_finish', 'embedding-settlement'],
    ['widget_begin', 'widget-chat-reservation'],
    ['widget_reserve', 'widget-knowledge-reservation'],
    ['widget_finish', 'widget-chat-settlement'],
]);

const ledgerChecks = new Set([
    'chat_test_turns_check', 'chat_test_turns_check1', 'chat_test_turns_status_check',
    'chat_test_turns_reserved_tokens_check', 'chat_test_turns_operation_check',
    'chat_test_turns_estimated_usd_check', 'chat_test_turns_actual_tokens_settlement_check',
]);

export function reportQuotaCheckViolation(rpc: string, error: unknown) {
    const stage = stages.get(rpc);
    if (!stage || typeof error !== 'object' || error === null || Reflect.get(error, 'code') !== '23514') return;

    const message: unknown = Reflect.get(error, 'message');
    // PostgREST sends the constraint name in PostgreSQL's primary message.
    // Only allowlisted identifiers enter the log. DETAIL can contain the whole row.
    const name = typeof message === 'string'
        ? /^new row for relation "chat_test_turns" violates check constraint "([a-z0-9_]+)"$/.exec(message)?.[1]
        : undefined;
    console.error('AI quota constraint violation', {
        sqlstate: '23514', rpc: `public.${rpc}`, stage,
        constraint: name && ledgerChecks.has(name) ? name : 'unknown',
    });
}
