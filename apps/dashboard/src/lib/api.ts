import { browserClient } from './supabase/browser';
import { publicEnv } from './env';
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
    const { data: { session } } = await browserClient().auth.getSession();
    if (!session)
        throw new Error('Your session has expired. Please sign in again.');
    const response = await fetch(`${publicEnv().api}/api${path}`, { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` }, cache: 'no-store' });
    if (response.status === 204)
        return undefined as T;
    const body = await response.json();
    if (!response.ok)
        throw new Error(body.error?.message ?? 'Request failed');
    return body.data;
}
