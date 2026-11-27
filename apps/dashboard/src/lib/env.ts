import { z } from 'zod';
export function publicEnv() {
    const parsed = z.object({ url: z.url(), key: z.string().min(20), api: z.url() }).safeParse({ url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, api: process.env.NEXT_PUBLIC_API_URL });
    if (!parsed.success)
        throw new Error('Configure NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and NEXT_PUBLIC_API_URL.');
    return parsed.data;
}
export function isConfigured() {
    try {
        publicEnv();
        return true;
    }
    catch {
        return false;
    }
}
