const REQUEST_TIMEOUT_MS = 15_000;

/** Bound browser requests without discarding cancellation from the caller. */
export async function supabaseFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
    timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
    const deadline = AbortSignal.timeout(timeoutMs);
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
    try {
        return await fetch(input, { ...init, signal });
    } catch (error) {
        if (deadline.aborted && !callerSignal?.aborted) {
            throw new Error('The sign-in service did not respond in time. Check your connection and try again.');
        }
        throw error;
    }
}

export function authErrorMessage(error: unknown): string {
    if (error instanceof Error && error.name === 'AuthRetryableFetchError') {
        return 'Unable to reach the sign-in service. Check your connection and try again. If this continues, contact your administrator.';
    }
    return error instanceof Error ? error.message : 'Unable to sign in. Please try again.';
}
