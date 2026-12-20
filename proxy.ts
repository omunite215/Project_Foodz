import { type NextRequest, NextResponse } from 'next/server';
import { LOWERCASE_PATHS } from '@/lib/content/items';
import { REQUEST_PATH_HEADER, REQUEST_SEARCH_HEADER } from '@/lib/request-path';
import { buildCsp, originOf, permissionsPolicy, storageOrigins } from '@/server/security/csp';

/** Browsers send what the policy blocked here (app/api/csp-report/route.ts). */
const CSP_REPORT_PATH = '/api/csp-report';

// Runs before every page request. Authorization is NOT decided here (that happens in the
// data access layer); this only attaches per-request security headers and a request id.
export function proxy(request: NextRequest) {
  // F15 C §8.5: a site page's address in capitals (/Terms) goes to its lowercase form, query kept.
  // An exact list, so nothing else is lowercased.
  const lower = request.nextUrl.pathname.toLowerCase();
  if (lower !== request.nextUrl.pathname && LOWERCASE_PATHS.has(lower)) {
    const target = request.nextUrl.clone();
    target.pathname = lower;
    return NextResponse.redirect(target, 308);
  }

  const nonce = btoa(crypto.randomUUID());
  const requestId = request.headers.get('x-request-id') ?? crypto.randomUUID();
  const isDev = process.env.NODE_ENV === 'development';

  const pusherHost = process.env.NEXT_PUBLIC_PUSHER_HOST;
  const socketOrigins = pusherHost
    ? [
        `${process.env.NEXT_PUBLIC_PUSHER_USE_TLS === 'true' ? 'wss' : 'ws'}://${pusherHost}:${process.env.NEXT_PUBLIC_PUSHER_PORT ?? 443}`,
      ]
    : ['wss://*.pusher.com'];

  const csp = buildCsp({
    nonce,
    isDev,
    isHttps: process.env.NEXT_PUBLIC_SITE_URL?.startsWith('https://') ?? false,
    imageOrigins: [originOf(process.env.S3_PUBLIC_URL)].filter((v): v is string => Boolean(v)),
    storageOrigins: storageOrigins(process.env),
    socketOrigins,
    reportUri: CSP_REPORT_PATH,
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('x-request-id', requestId);
  requestHeaders.set('content-security-policy', csp);
  // Next answers a path it cannot percent-decode ("/menu/%ff") with a bare 500 and none of the
  // security headers, so such requests get the storefront's "couldn't read that address" page
  // instead, with a 400 and the usual headers (S H6).
  const decodable = isDecodable(request.nextUrl.pathname);
  // The page asked for, so a signed-out visit to /account… can return there after sign-in.
  requestHeaders.set(REQUEST_PATH_HEADER, decodable ? requestedPath(request.nextUrl) : '/');
  // A dish address keeps its query through a redirect (F12.5 §8.3): layouts get no search params.
  // Never one the client sent.
  requestHeaders.delete(REQUEST_SEARCH_HEADER);
  const search = requestedSearch(request.nextUrl);
  if (search && isDishAddress(request.nextUrl.pathname)) {
    requestHeaders.set(REQUEST_SEARCH_HEADER, search);
  }

  const response = decodable
    ? NextResponse.next({ request: { headers: requestHeaders } })
    : NextResponse.rewrite(new URL('/bad-request', request.url), {
        status: 400,
        request: { headers: requestHeaders },
      });
  if (!decodable) response.headers.set('cache-control', 'no-store');
  response.headers.set('content-security-policy', csp);
  response.headers.set('permissions-policy', permissionsPolicy(request.nextUrl.pathname));
  response.headers.set('x-request-id', requestId);
  return response;
}

/** The requested query (`?…`, or ''), without the router's own cache-busting parameter. */
function requestedSearch(url: Pick<URL, 'search'>) {
  const search = new URLSearchParams(url.search);
  search.delete('_rsc');
  const query = search.toString();
  return query ? `?${query}` : '';
}

/** The requested path and query, without the router's own cache-busting parameter. */
function requestedPath(url: Pick<URL, 'pathname' | 'search'>) {
  return `${url.pathname}${requestedSearch(url)}`;
}

/** `/menu/<one segment>`: a dish's page, its address checked by the page itself. */
function isDishAddress(pathname: string) {
  return /^\/menu\/[^/]+$/.test(pathname);
}

function isDecodable(pathname: string) {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}

export const config = {
  matcher: [
    {
      source:
        '/((?!api|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.well-known).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
