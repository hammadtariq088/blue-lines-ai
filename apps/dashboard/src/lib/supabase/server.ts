import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { publicEnv } from '../env';
export async function serverClient() {
    const jar = await cookies();
    const env = publicEnv();
    return createServerClient(env.url, env.key, { cookies: { getAll: () => jar.getAll(), setAll(values) {
                try {
                    values.forEach(({ name, value, options }) => jar.set(name, value, options));
                }
                catch { /* Proxy persists refresh cookies when Server Components cannot write. */ }
            } } });
}
