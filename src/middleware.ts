import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

// Pages anyone can open: sign-in, invite/reset links, temps' private links, Twilio and cron endpoints.
const PUBLIC = [/^\/portal\/(login|auth|manifest\.webmanifest)/, /^\/login/, /^\/auth\//, /^\/o\//, /^\/s\//, /^\/v\//, /^\/c\//, /^\/careers(\/|$)/, /^\/robots\.txt$/, /^\/sitemap\.xml$/, /^\/w\//, /^\/r\//, /^\/b\//, /^\/me\//, /^\/i\//, /^\/site(\/|$)/, /^\/api\/inductions\/[^/]+\/dayone$/, /^\/join/, /^\/week\//, /^\/register$/, /^\/apply$/, /^\/api\/sms\//, /^\/api\/cron\//, /^\/api\/apply\//, /^\/api\/inbound\//, /^\/evri-dhl\/?$/, /^\/demo\//, /^\/api\/demo\//];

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
  // getClaims checks the sign-in token's signature on the spot instead of asking Supabase's
  // servers on every click (it only goes to the server when the project still uses the old
  // shared-secret keys, which is what getUser always did). Pages still do their own full check.
  const { data } = await supabase.auth.getClaims();
  const path = request.nextUrl.pathname;

  if (!data?.claims?.sub && !PUBLIC.some((r) => r.test(path))) {
    const url = request.nextUrl.clone();
    // Clients sign in on their own page (email link, no password).
    url.pathname = path.startsWith('/portal') ? '/portal/login' : '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }
  // A temp opening one of their own links: remember them on this phone, so scanning a site's QR poster
  // (/c/<code>) knows who they are with no code or password. Holds only the link's token.
  const own = path.match(/^\/(s|me|r|b)\/([0-9a-f-]{36})\/?$/i) ?? path.match(/^\/(v)\/([A-Za-z0-9]{6})\/?$/);
  if (own) response.cookies.set('sr_who', `${own[1]}:${own[2]}`, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 400 * 864e2 });
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|logo.png|icon-|apple-touch-icon|manifest.webmanifest|site-manifest.webmanifest|sw.js).*)'],
};
