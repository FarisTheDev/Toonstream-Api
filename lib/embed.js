/**
 * lib/embed.js — shared embed/video URL resolution.
 *
 * Video hosts wrap streams in interstitial "embed" pages that expose the
 * playable target in different ways: an <iframe> (often lazy-loaded via
 * data-src), or a script that assigns `file`/`sources`. Players refuse to play
 * when the API hands back the wrapper itself or a mangled URL, so extraction
 * here is careful about:
 *
 *   - HTML entities in attributes (&#038; / &amp;)
 *   - JS string escapes inside scripts (https:\/\/… , \u0026)
 *   - relative and protocol-relative URLs (resolved against the page URL)
 *   - lazy-loaded iframes (data-src / data-lazy-src / data-embed)
 *   - pages with no iframe at all (fallback to direct media URLs)
 *   - *nested* embeds: the first iframe is often another wrapper page whose
 *     own iframe (or script) finally holds the stream — the chain is followed
 *     a few hops deep so callers get the real media, not an intermediary.
 */

import { absolutizeUrl } from './helper.js';
import {
  buildRequestHeaders,
  cookieHeaderFromMap,
  fetchUrl,
  parseSetCookiePairs,
} from './scrape.js';

const MEDIA_URL_RE = /\.(?:mp4|m3u8|mkv|webm|mov)(?:$|[?#])/i;
const STREAM_HINT_RE = /(?:manifest|hls|playlist|\.m3u8)/i;

// iframes that are chrome/social widgets, not video players.
const IFRAME_DENY_RE = /(?:facebook\.com\/plugins|platform\.twitter|recaptcha|google\.com\/(?:maps|recaptcha)|gravatar|disqus|doubleclick)/i;

// Attributes that can carry the embed URL, in priority order.
const IFRAME_SRC_ATTRS = ['data-src', 'data-lazy-src', 'data-embed', 'src'];

/** True when a URL points at a streamable file rather than a wrapper page. */
export function looksLikeMedia(url) {
  return MEDIA_URL_RE.test(String(url ?? ''));
}

/**
 * Build the absolute URL of the API's CORS media proxy for a media URL.
 * Frontend players (hls.js etc.) should load `stream_url` instead of the raw
 * media URL whenever it is present — raw stream hosts often send no
 * `Access-Control-Allow-Origin`, which browsers refuse to hand to JS.
 *
 * @param {string} mediaUrl - Absolute media URL (m3u8/ts/mp4/…)
 * @param {string} apiBase  - Absolute API origin, e.g. 'https://api.example'
 * @param {string} [referer] - Player/embed page the browser would send as
 *                             Referer (hotlink-protected hosts require it)
 * @returns {string}
 */
export function streamProxyUrl(mediaUrl, apiBase, referer) {
  let out = `${apiBase}/api/stream?url=${encodeURIComponent(mediaUrl)}`;
  if (referer) out += `&referer=${encodeURIComponent(referer)}`;
  return out;
}

/** Extract the first usable player iframe URL from an embed page. */
export function extractIframeSrc(html, pageUrl) {
  for (const match of String(html).matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = match[0];
    if (IFRAME_DENY_RE.test(tag)) continue;
    for (const attr of IFRAME_SRC_ATTRS) {
      const attrMatch = tag.match(
        new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
      );
      const raw = attrMatch?.[1] ?? attrMatch?.[2] ?? attrMatch?.[3];
      const absolute = absolutizeUrl(raw, pageUrl);
      if (absolute && !IFRAME_DENY_RE.test(absolute)) return absolute;
    }
  }
  return null;
}

/**
 * Collect direct media URLs (mp4/m3u8/…) from inline scripts and markup.
 * Returns them in play-order: mp4 first (universally playable), then HLS.
 */
export function extractMediaUrls(html, pageUrl) {
  const source = String(html)
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/');
  const found = [];
  const seen = new Set();
  const push = (raw) => {
    const absolute = absolutizeUrl(raw, pageUrl);
    if (!absolute || seen.has(absolute)) return;
    seen.add(absolute);
    found.push(absolute);
  };

  // "file": "…", 'src': '…', "url": "…", "play_url": "…" etc. inside scripts.
  for (const match of source.matchAll(/["'](?:file|src|url|source|play_?url|video_?url)["']\s*:\s*["']([^"']+)["']/gi)) {
    if (MEDIA_URL_RE.test(match[1]) || STREAM_HINT_RE.test(match[1])) push(match[1]);
  }
  // Bare media URLs anywhere (sources arrays, plain attributes).
  for (const match of source.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
    if (MEDIA_URL_RE.test(match[0])) push(match[0]);
  }

  const mp4 = found.filter(url => /\.mp4(?:$|[?#])/i.test(url));
  const m3u8 = found.filter(url => /\.m3u8(?:$|[?#])/i.test(url));
  const rest = found.filter(url => !mp4.includes(url) && !m3u8.includes(url));
  return [...mp4, ...m3u8, ...rest];
}

/** Play-order sort across pages: mp4 first, then HLS, then everything else. */
function orderMediaUrls(urls) {
  const mp4  = urls.filter(url => /\.mp4(?:$|[?#])/i.test(url));
  const m3u8 = urls.filter(url => /\.m3u8(?:$|[?#])/i.test(url));
  const rest = urls.filter(url => !mp4.includes(url) && !m3u8.includes(url));
  return [...mp4, ...m3u8, ...rest];
}

// Pages that announce the content is gone (expired files, parked domains).
// Surfaced as status "dead" so consumers can skip these servers entirely.
const DEAD_PAGE_RE = /video (?:is )?(?:unavailable|expired|removed|deleted)|no longer here|may have expired|(?:domain|site|video)[\s\S]{0,80}for sale|has been (?:deleted|removed)|content (?:deleted|unavailable)|file (?:was )?(?:deleted|removed)/i;

/**
 * Resolve an embed page to its playable target(s), following nested wrapper
 * pages (iframe → iframe → …) up to `maxHops` deep.
 *
 * Anti-bot behaviour: every hop sends browser-faithful headers with a
 * Referer chain (hop 0 uses `referer` if given, later hops referer to their
 * parent page), and Set-Cookie values are persisted per host so session /
 * clearance cookies survive across hops. Challenge walls are classified and
 * surfaced as status 'blocked' instead of a misleading 'unreachable'.
 *
 * Returns `{ ok, http_status, status, blocked_by, resolved_url, iframe_src,
 * video_url, media_urls, redirect_target }`, every URL absolute. `status` is
 * one of:
 *
 *   - 'resolved'    — direct media was found (video_url is playable)
 *   - 'blocked'     — anti-bot wall (Cloudflare/captcha/bot check) refused us
 *   - 'no-media'    — page loaded but nothing streamable was extracted
 *   - 'dead'        — the page itself says the video is gone / expired
 *   - 'unreachable' — the host could not be fetched at all
 *
 * `video_url` / `redirect_target` prefer direct media (what players can
 * actually play), then the first player iframe, then the original page.
 * Never throws — a failed fetch degrades to redirecting at the original URL.
 *
 * Time budgets keep serverless handlers inside their wall-clock limit:
 * each hop fetch gets `fetchTimeoutMs` (default 10s) and the whole loop
 * stops at `timeoutMs` (default 30s), reporting what it has so far.
 */
export async function resolveEmbed(pageUrl, { maxHops = 3, timeoutMs = 30_000, fetchTimeoutMs = 10_000, referer = null } = {}) {
  const startedAt = Date.now();
  const visited = new Set();
  const collected = [];
  const pageTexts = [];
  const cookieJar = new Map(); // host → Map(name → value)
  let current = pageUrl;
  let previousUrl = null;
  let firstIframe = null;
  let ok = false;
  let httpStatus = 0;
  let blockedBy = null;

  for (let hop = 0; hop < maxHops; hop += 1) {
    if (!current || visited.has(current)) break;
    if (Date.now() - startedAt > timeoutMs) break;
    visited.add(current);

    let host = '';
    try { host = new URL(current).host; } catch { break; }

    const cookie = cookieHeaderFromMap(cookieJar.get(host));
    const hopReferer = hop === 0 ? referer : previousUrl;
    const res = await fetchUrl(
      current,
      buildRequestHeaders({ url: current, referer: hopReferer, cookie: cookie || undefined, dest: 'document' }),
      fetchTimeoutMs,
    );
    httpStatus = res.status;

    // Persist cookies for this host — later hops (and challenge retries) need
    // whatever the page just set.
    if (res.setCookies?.length) {
      const jar = cookieJar.get(host) || new Map();
      for (const [name, value] of parseSetCookiePairs(res.setCookies)) jar.set(name, value);
      cookieJar.set(host, jar);
    }
    if (res.blocked && !blockedBy) blockedBy = res.blocked;

    if (!res.ok) break;
    ok = true;

    const html = res.text();
    pageTexts.push(html.slice(0, 8192));
    for (const url of extractMediaUrls(html, current)) {
      if (!collected.includes(url)) collected.push(url);
    }

    const iframeSrc = extractIframeSrc(html, current);
    if (!iframeSrc) break;
    if (!firstIframe) firstIframe = iframeSrc;

    // A frame that is itself a wrapper page (not a streamable file) gets
    // followed — this is the "nested embed" case players choke on.
    if (!looksLikeMedia(iframeSrc)) {
      previousUrl = current;
      current = iframeSrc;
      continue;
    }
    if (!collected.includes(iframeSrc)) collected.push(iframeSrc);
    break;
  }

  const mediaUrls = orderMediaUrls(collected);
  const dead = pageTexts.some(text => DEAD_PAGE_RE.test(text));
  return {
    ok,
    http_status: httpStatus,
    status: mediaUrls.length
      ? 'resolved'
      : blockedBy
        ? 'blocked'
        : dead
          ? 'dead'
          : ok
            ? 'no-media'
            : 'unreachable',
    blocked_by: blockedBy,
    resolved_url: pageUrl,
    iframe_src: firstIframe,
    video_url: mediaUrls[0] ?? null,
    media_urls: mediaUrls,
    redirect_target: mediaUrls[0] ?? firstIframe ?? pageUrl,
  };
}
