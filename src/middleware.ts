import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

// Pages anyone can open: sign-in, invite/reset links, temps' private links, Twilio and cron endpoints.
const PUBLIC = [/^\/portal\/(login|auth|manifest\.webmanifest)/, /^\/login/, /^\/auth\//, /^\/o\//, /^\/s\//, /^\/v\//, /^\/careers(\/|$)/, /^\/robots\.txt$/, /^\/sitemap\.xml$/, /^\/w\//, /^\/r\//, /^\/b\//, /^\/me\//, /^\/i\//, /^\/site(\/|$)/, /^\/api\/inductions\/[^/]+\/dayone$/, /^\/join/, /^\/register$/, /^\/apply$/, /^\/api\/sms\//, /^\/api\/cron\//, /^\/api\/apply\//, /^\/api\/inbound\//];

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(list) {
          list.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );

  // Refreshes the session cookie if needed. Must run on every request.
  const { data } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;

  if (!data.user && !PUBLIC.some((r) => r.test(path))) {
    const url = request.nextUrl.clone();
    // Clients sign in on their own page (email link, no password).
    url.pathname = path.startsWith('/portal') ? '/portal/login' : '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|logo.png|icon-|apple-touch-icon|manifest.webmanifest|site-manifest.webmanifest|sw.js).*)'],
};
