import { NextResponse, type NextRequest } from 'next/server';

/** Strict per-request Content Security Policy for every page. API requests are only marked as coming from this web app. */
export function proxy(req: NextRequest) {
  if (req.nextUrl.pathname.startsWith('/api/')) {
    const headers = new Headers(req.headers);
    headers.set('x-proxy-secret', process.env.PROXY_SECRET ?? '');
    // Vercel replaces x-real-ip itself. Anywhere else a visitor could invent it.
    headers.delete('x-client-ip');
    if (process.env.VERCEL) headers.set('x-client-ip', req.headers.get('x-real-ip') ?? '');
    return NextResponse.next({ request: { headers } });
  }
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV === 'development';
  const csp = [
    "default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "connect-src 'self'" + (dev ? ' ws:' : ''), "worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
  const headers = new Headers(req.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'same-origin');
  res.headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  return res;
}
export const config = { matcher: '/((?!_next/static|_next/image|favicon.ico).*)' };
