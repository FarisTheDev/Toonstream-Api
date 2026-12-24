/**
 * Cloudflare Pages Function — ToonsWorld API proxy + edge cache.
 *
 * Why this exists: the browser talks to this Worker (same origin), and the
 * Worker talks to the upstream ToonsWorld API. That gives us
 *   1. a shared edge cache, so 10,000 viewers of one episode cause ONE
 *      upstream scrape per 5 minutes instead of 10,000 (the upstream API is
 *      the expensive part: /api/episode resolves every server in-process),
 *   2. stale-while-error, so a slow/failed upstream still serves the last good
 *      payload instead of breaking the page,
 *   3. one origin: no CORS, no mixed content, and a place to add auth or
 *      per-IP rate limiting later without touching the frontend.
 *
 * What it deliberately does NOT proxy: video. `streamUrl` and iframe `src`
 * are loaded by the browser straight from their hosts — pushing video bytes
 * through a Worker would blow the free plan's CPU/egress budget for no gain.
 *
 * Only `onRequestGet` is exported on purpose: in Pages Functions an exported
 * `onRequest` runs for *every* method and shadows the method-specific handlers
 * (which would answer 405 to the proxied GETs). Pages replies 405 to other
 * methods on its own.
 *
 * Deployed automatically by Cloudflare Pages when `functions/` exists in the
 * repo. Static assets are excluded via site/_routes.json so they never invoke
 * this Worker.
 */

const UPSTREAM = 'https://toonstreamapi-six.vercel.app';

const FRESH_MS = 5 * 60 * 1000;  // serve from cache without revalidating
const STALE_MS = 60 * 60 * 1000; // keep serving stale if upstream is unhappy

// Only the read-only endpoints the frontend uses. This Worker must never
// become an open proxy.
const ALLOWED = [
  /^\/home$/,
  /^\/api\/(?:anime|hindi|search|series|episode|catalog|category|letter|cast|movies|s_movies)$/,
];

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extra,
    },
  });

export async function onRequestGet({ request, params, waitUntil }) {
  const url = new URL(request.url);
  const segments = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
  const path = `/${segments.join('/')}`.replace(/\/+$/, '') || '/';

  if (!ALLOWED.some((re) => re.test(path))) {
    return json({ success: false, error: 'Path not allowed by proxy' }, 403);
  }

  const target = new URL(`${UPSTREAM}${path}`);
  target.search = url.search;

  const cache = caches.default;
  const cacheKey = new Request(`https://tw-proxy.internal${path}${url.search}`);

  const cached = await cache.match(cacheKey);
  const cachedAt = Number(cached?.headers.get('x-tw-at') || 0);
  if (cached && Date.now() - cachedAt < FRESH_MS) return relay(cached, 'HIT');

  let upstream = null;
  try {
    upstream = await fetch(target.toString(), {
      headers: {
        accept: 'application/json',
        // Identify ourselves so upstream logs/monitoring stay readable.
        'user-agent': 'ToonsWorld/1.0 (+cloudflare-pages proxy)',
      },
      redirect: 'follow',
    });
  } catch {
    upstream = null;
  }

  const usable = upstream && upstream.ok
    && (upstream.headers.get('content-type') || '').includes('json');

  if (!usable) {
    // Serve the last good payload rather than an error page, if it is young
    // enough. This is what keeps the UI alive when the upstream scrape is slow
    // or the source site rate-limits us.
    if (cached && Date.now() - cachedAt < STALE_MS) return relay(cached, 'STALE');
    return json(
      { success: false, error: `Upstream unavailable${upstream ? ` (${upstream.status})` : ''}` },
      502,
    );
  }

  const body = await upstream.text();
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'public, max-age=120, s-maxage=300, stale-while-revalidate=600',
    'x-tw-at': String(Date.now()),
  });
  const outgoing = new Response(body, { status: 200, headers });

  waitUntil(cache.put(cacheKey, outgoing.clone()));
  return relay(outgoing, 'MISS');
}

function relay(response, state) {
  const headers = new Headers(response.headers);
  headers.delete('x-tw-at');            // internal bookkeeping only
  headers.set('x-tw-proxy', state);    // HIT | MISS | STALE — handy in devtools
  headers.set('access-control-allow-origin', '*');
  return new Response(response.body, { status: response.status, headers });
}
