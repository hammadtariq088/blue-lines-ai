import { aiQuotaSnapshot } from '@blue-lines/shared';

export function describeChatError(message: string, details?: { quota?: unknown; rate?: { windowResetAt?: unknown } }) {
    const quota = aiQuotaSnapshot.safeParse(details?.quota);
    if (quota.success) {
        const { requestedTokens, chatbot, project, resetAt } = quota.data;
        const number = (value: number) => value.toLocaleString();
        return [
            message,
            requestedTokens === null ? '' : `Requested ${number(requestedTokens)} tokens.`,
            `Chatbot has ${number(chatbot.accounted)} accounted and ${number(chatbot.remaining)} remaining.`,
            project ? `Project has ${number(project.accounted)} accounted and ${number(project.remaining)} remaining.` : '',
            `Daily reset ${new Date(resetAt).toUTCString()}.`,
        ].filter(Boolean).join(' ');
    }
    const reset = details?.rate?.windowResetAt;
    return typeof reset === 'string' && Number.isFinite(Date.parse(reset))
        ? `${message} Try again after ${new Date(reset).toUTCString()}.` : message;
}
