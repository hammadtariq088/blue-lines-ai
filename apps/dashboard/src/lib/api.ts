import { browserClient } from './supabase/browser';
import { publicEnv } from './env';
import { describeChatError } from './chat-error';

export async function apiFetch(path: string, options: RequestInit = {}) {
    const { data: { session } } = await browserClient().auth.getSession();
    if (!session) throw new Error('Your session has expired. Please sign in again.');
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${session.access_token}`);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const response = await fetch(`${publicEnv().api}/api${path}`, {
        ...options, headers,
        cache: 'no-store',
    });
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        const message = response.status === 404 && path.includes('/internal-chat')
            ? 'Private chat is disabled or this record is unavailable.'
            : response.status === 404 && path.startsWith('/support/')
            ? 'This support workspace or record is unavailable.'
            : body?.error?.message ?? 'Request failed';
        throw new Error(response.status === 429 && path.includes('/internal-chat')
            ? describeChatError(message, body?.error?.details) : message);
    }
    return response;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await apiFetch(path, options);
    if (response.status === 204) return undefined as T;
    return (await response.json()).data;
}
