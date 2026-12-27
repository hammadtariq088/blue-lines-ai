export function describeChatError(message: string, details?: { retryAt?: unknown }) {
    const reset = details?.retryAt;
    return typeof reset === 'string' && Number.isFinite(Date.parse(reset))
        ? `${message} Try again after ${new Date(reset).toUTCString()}.` : message;
}
