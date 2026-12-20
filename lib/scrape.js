/**
 * lib/scrape.js — Universal Scraper (Edge Runtime edition)
 *
 * FIX: Replaced got-scraping (Node.js-only, uses node:http, node:https,
 *      node:stream, node:crypto, etc.) with native fetch API, which is
 *      fully supported in Vercel Edge Runtime.
 *
 * All API files (cast.js, home.js, etc.) remain unchanged.
 */

import { BASE_URL } from '../src/config.js';

export const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept':          'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate, br',
  'Connection':      'keep-alive',
  'Upgrade-Insecure-Requests': '1',
  'Sec-Fetch-Dest':  'document',
  'Sec-Fetch-Mode':  'navigate',
  'Sec-Fetch-Site':  'none',
  'Cache-Control':   'max-age=0',
};

/**
 * Returns the configured base URL from src/config.js.
 * Kept as an async function so callers don't need to change.
 */
export async function getBaseUrl() {
  return BASE_URL;
}

/**
 * Fetch a page using native fetch (Edge Runtime compatible).
 *
 * @param {string} path  - URL path, e.g. '/series/one-piece/'
 * @returns {{ html: string, baseUrl: string }}
 */
export async function fetchPage(path) {
  const targetUrl = BASE_URL + (path.startsWith('/') ? path : '/' + path);

  const response = await fetch(targetUrl, {
    method:   'GET',
    headers:  BROWSER_HEADERS,
    redirect: 'follow',
    signal:   AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} — ${targetUrl}`);
  }

  const html = await response.text();
  return { html, baseUrl: BASE_URL };
}

/* ── Anti-bot / anti-hotlink layer ─────────────────────────────────────
 *
 * Video hosts refuse requests that do not look like they come from a real
 * browser player: missing or wrong Referer (hotlink protection), missing
 * Sec-Fetch-* context, no session cookies across iframe hops, and
 * Cloudflare-style JS challenge walls. The helpers below build browser-faithful
 * request headers, persist cookies across a resolution chain, and classify
 * challenge responses so callers can react instead of piping challenge HTML
 * into a <video> element.
 */

/** Cloudflare-specific challenge markers (body ≤ 8 KB scanned). */
const CF_CHALLENGE_RE = /cf-chl-|_cf_chl_opt|challenge-platform|cf-turnstile|cf_clearance|just a moment\.\.\.|checking your browser|enable javascript and cookies to continue|attention required!|why have i been blocked|sorry, you have been blocked/i;

/** Generic bot-wall / captcha markers. */
const CHALLENGE_RE = /verify you are (?:a )?(?:human|robot)|are you a robot|captcha|security check|unusual traffic|not a robot/i;

const CF_STATUS = new Set([403, 429, 503, 520, 521, 522, 523, 524]);

/**
 * Classify an upstream response as an anti-bot block.
 * Returns one of: 'cloudflare' | 'challenge' | 'bot-wall' | 'rate-limit' | null.
 */
export function classifyUpstreamBlock(status, contentType = '', bodyText = '', headers = null) {
  const header = name => (typeof headers?.get === 'function' ? headers.get(name) : '') || '';
  const server = header('server').toLowerCase();
  const mitigated = header('cf-mitigated').toLowerCase() === 'challenge';
  const html = /html/i.test(contentType);
  const sample = String(bodyText).slice(0, 8192);

  if (mitigated) return 'cloudflare';
  if (CF_STATUS.has(status) && server.includes('cloudflare')) return 'cloudflare';
  if (html && CF_CHALLENGE_RE.test(sample)) return 'cloudflare';
  if ((status === 403 || status === 503) && html && CHALLENGE_RE.test(sample)) return 'challenge';
  if (status === 403 && html) return 'bot-wall';
  if (status === 429) return 'rate-limit';
  // Soft blocks: a 200 interstitial that only looks like a challenge page.
  if (status >= 200 && status < 300 && html && CHALLENGE_RE.test(sample)) return 'challenge';
  return null;
}

/**
 * Build browser-faithful request headers for an outbound fetch.
 *
 * @param {object} opts
 * @param {string} [opts.url]     - target URL (for Sec-Fetch-Site computation)
 * @param {string} [opts.referer] - Referer to send (parent page / player page)
 * @param {string} [opts.origin]  - Origin to send (hotlink/CSRF-style checks)
 * @param {string} [opts.cookie]  - Cookie header value
 * @param {string} [opts.dest]    - Sec-Fetch-Dest ('document' | 'video' | …)
 * @param {string} [opts.mode]    - Sec-Fetch-Mode override
 */
export function buildRequestHeaders({ url, referer, origin, cookie, dest = 'document', mode } = {}) {
  const headers = { ...BROWSER_HEADERS };
  headers['Sec-Fetch-Dest'] = dest;
  headers['Sec-Fetch-Mode'] = mode || (dest === 'document' ? 'navigate' : 'cors');
  if (referer) {
    headers.Referer = referer;
    headers['Sec-Fetch-Site'] = fetchSite(url, referer);
  } else {
    headers['Sec-Fetch-Site'] = 'none';
  }
  if (origin) headers.Origin = origin;
  if (cookie) headers.Cookie = cookie;
  return headers;
}

/** Browser-accurate Sec-Fetch-Site value for url requested from referer. */
function fetchSite(url, referer) {
  try {
    const target = new URL(url);
    const from = new URL(referer);
    if (target.origin === from.origin) return 'same-origin';
    if (target.hostname === from.hostname ||
        target.hostname.endsWith(`.${from.hostname}`) ||
        from.hostname.endsWith(`.${target.hostname}`)) return 'same-site';
    return 'cross-site';
  } catch {
    return 'cross-site';
  }
}

/** Parse `Set-Cookie` header values into a name→value map (attributes dropped). */
export function parseSetCookiePairs(setCookies = []) {
  const jar = new Map();
  for (const raw of setCookies) {
    const [pair] = String(raw).split(';');
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (name) jar.set(name, value);
  }
  return jar;
}

/** Serialize a name→value map into a `Cookie` request header value. */
export function cookieHeaderFromMap(map) {
  if (!map || map.size === 0) return '';
  return [...map].map(([name, value]) => `${name}=${value}`).join('; ');
}

/**
 * Convenience wrapper: fetch any arbitrary URL with native fetch.
 * Used by api/embed.js and api/s_movies.js.
 *
 * Carries anti-bot context: response headers are exposed (Set-Cookie for
 * cookie jars) and challenge walls are classified in `blocked`.
 *
 * @param {string} url     - Full URL to fetch
 * @param {object} headers - Optional extra headers (see buildRequestHeaders)
 * @param {number} timeoutMs - Per-request timeout (default 30s)
 * @returns {{ ok: boolean, status: number, blocked: string|null, setCookies: string[], text: () => string, json: () => any }}
 */
export async function fetchUrl(url, headers = {}, timeoutMs = 30_000) {
  try {
    const response = await fetch(url, {
      method:   'GET',
      headers:  { ...BROWSER_HEADERS, ...headers },
      redirect: 'follow',
      signal:   AbortSignal.timeout(timeoutMs),
    });

    const body = await response.text();
    const contentType = response.headers.get('content-type') || '';
    const setCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);

    return {
      ok:     response.ok,
      status: response.status,
      blocked: classifyUpstreamBlock(response.status, contentType, body, response.headers),
      setCookies,
      text:   () => body,
      json:   () => JSON.parse(body),
    };
  } catch (err) {
    return {
      ok:     false,
      status: 0,
      blocked: null,
      setCookies: [],
      text:   () => '',
      json:   () => null,
    };
  }
}
