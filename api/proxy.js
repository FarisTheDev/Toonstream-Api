// api/proxy.js — safe same-origin fallback for paths without a JSON scraper.
export const config = { runtime: 'edge' };

import { BASE_URL } from '../src/config.js';
import { BROWSER_HEADERS } from '../lib/scrape.js';
import { json, guardMethod } from '../lib/helper.js';

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  const { searchParams } = new URL(request.url);
  const requestedPath = searchParams.get('path');
  if (!requestedPath) return json({ success: false, error: 'Parameter "path" is required.' }, 400);

  let target;
  try {
    target = new URL(requestedPath, `${BASE_URL}/`);
  } catch {
    return json({ success: false, error: 'Invalid upstream path.' }, 400);
  }

  const allowedOrigin = new URL(BASE_URL).origin;
  if (target.origin !== allowedOrigin || target.username || target.password)
    return json({ success: false, error: 'Only paths on the configured site can be proxied.' }, 400);

  try {
    const upstream = await fetch(target, {
      method: 'GET',
      headers: BROWSER_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(25_000),
    });
    const headers = new Headers({
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': upstream.ok ? 'public, s-maxage=300, stale-while-revalidate=600' : 'no-store',
    });
    const contentType = upstream.headers.get('content-type');
    if (contentType) headers.set('Content-Type', contentType);
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    return json({ success: false, error: `Upstream request failed: ${error.message}` }, 502);
  }
}
