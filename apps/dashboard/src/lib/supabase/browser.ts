import { createBrowserClient } from '@supabase/ssr';
import { publicEnv } from '../env';
import { supabaseFetch } from './fetch';

export function browserClient() {
    const env = publicEnv();
    return createBrowserClient(env.url, env.key, {
        global: { fetch: supabaseFetch },
    });
}
