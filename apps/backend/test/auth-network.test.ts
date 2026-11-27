import { afterEach, describe, expect, it, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { authErrorMessage, supabaseFetch } from '../../dashboard/src/lib/supabase/fetch';

afterEach(() => vi.unstubAllGlobals());

function stalledFetch() {
    vi.stubGlobal('fetch', vi.fn((_input: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
        const signal = init.signal!;
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    })));
}

describe('browser auth network handling', () => {
    it('cancels a stalled request and returns a useful message', async () => {
        stalledFetch();
        // Keep Node alive while the native timeout signal's unref timer runs.
        await Promise.all([
            expect(supabaseFetch('https://auth.example.invalid', undefined, 10)).rejects.toThrow('did not respond in time'),
            delay(30),
        ]);
    });
    it('preserves explicit caller cancellation', async () => {
        stalledFetch();
        const controller = new AbortController();
        const reason = new Error('Caller cancelled');
        const pending = supabaseFetch('https://auth.example.invalid', { signal: controller.signal });
        controller.abort(reason);
        await expect(pending).rejects.toBe(reason);
    });
    it('returns HTTP auth failures intact for the SDK to classify', async () => {
        const response = new Response(JSON.stringify({ code: 'invalid_credentials' }), { status: 400 });
        const fetcher = vi.fn().mockResolvedValue(response);
        vi.stubGlobal('fetch', fetcher);
        const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };
        await expect(supabaseFetch('https://auth.example.invalid', init)).resolves.toBe(response);
        expect(fetcher).toHaveBeenCalledWith('https://auth.example.invalid', expect.objectContaining(init));
    });
    it('distinguishes connectivity failures from credential errors', () => {
        const network = new Error('Failed to fetch');
        network.name = 'AuthRetryableFetchError';
        expect(authErrorMessage(network)).toContain('Unable to reach');
        expect(authErrorMessage(new Error('Invalid login credentials'))).toBe('Invalid login credentials');
    });
});
