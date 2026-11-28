import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isConfigured, publicEnv } from './lib/env';
export async function proxy(request: NextRequest) {
    let response = NextResponse.next({ request });
    if (!isConfigured())
        return NextResponse.redirect(new URL('/login', request.url));
    const env = publicEnv();
    const db = createServerClient(env.url, env.key, { cookies: { getAll: () => request.cookies.getAll(), setAll(values) { values.forEach(({ name, value }) => request.cookies.set(name, value)); response = NextResponse.next({ request }); values.forEach(({ name, value, options }) => response.cookies.set(name, value, options)); } } });
    const { data: { user } } = await db.auth.getUser();
    if (!user) {
        const redirect = NextResponse.redirect(new URL('/login', request.url));
        response.cookies.getAll().forEach(c => redirect.cookies.set(c));
        return redirect;
    }
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
}
export const config = { matcher: ['/dashboard/:path*', '/organizations/:path*', '/websites/:path*', '/chatbots/:path*', '/knowledge-base/:path*', '/conversations/:path*', '/leads/:path*', '/analytics/:path*', '/integrations/:path*', '/settings/:path*'] };
