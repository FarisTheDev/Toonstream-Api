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
    .replace(/\\+u0026/gi, '&')
    .replace(/\\+\//g, '/');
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

/**
 * Player pages frequently hide the media URL inside a packed script
 * (`eval(function(p,a,c,k,e,d){…}('payload',62,N,'dictionary'.split('|'),0,{}))`
 * — the Dean Edwards packer, used by JW Player / VPlayer setups). The URL is
 * not in the HTML at all in that case, so extraction finds nothing and the
 * server looks unplayable even though a browser plays it instantly.
 *
 * Unpacking is pure string substitution, so it works in an edge runtime: no
 * eval, no DOM. Returns the decoded source of every packed script found ('' if
 * none). Output is only ever used for URL extraction.
 */

/** Decode the packer's base-N token alphabet (base 62 by default). */
function packerToken(index, base) {
  let out = '';
  let value = index;
  do {
    const remainder = value % base;
    out = (remainder > 35 ? String.fromCharCode(remainder + 29) : remainder.toString(36)) + out;
    value = Math.floor(value / base);
  } while (value > 0);
  return out;
}

/** Turn a JS string literal's source form into its actual value. */
function unescapeJsString(raw) {
  return String(raw).replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[\s\S])/g, (match, escape) => {
    if (escape[0] === 'x' || escape[0] === 'u') {
      return String.fromCharCode(Number.parseInt(escape.slice(1), 16));
    }
    const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
    return simple[escape] ?? escape;
  });
}

// eval(function(p,a,c,k,e,d){…}('payload',62,N,'dict'.split('|'),0,{}))
const PACKED_SCRIPT_RE = /eval\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)[\s\S]{0,600}?\}\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])((?:\\.|(?!\5)[^\\])*)\5\s*\.\s*split\s*\(\s*(['"])\|\7\s*\)/g;

export function unpackPackedScripts(html) {
  const source = String(html ?? '');
  if (!source.includes('eval(')) return '';
  const decoded = [];
  for (const match of source.matchAll(PACKED_SCRIPT_RE)) {
    const payload = unescapeJsString(match[2]);
    const base = Number(match[3]) || 62;
    const count = Number(match[4]);
    const words = unescapeJsString(match[6]).split('|');
    // Guard rails: packed player configs are small; anything huge is not one
    // and is not worth the CPU time of a serverless invocation.
    if (!payload || !count || count > 20_000 || payload.length > 400_000) continue;
    const dictionary = new Map();
    for (let index = 0; index < count; index += 1) {
      dictionary.set(packerToken(index, base), words[index] ?? '');
    }
    decoded.push(payload.replace(/\w+/g, token => (dictionary.has(token) ? dictionary.get(token) : token)));
  }
  return decoded.join('\n');
}

/**
 * Media candidates from unpacked player configs. JW Player / VPlayer write the
 * stream into `file:`/`src:` keys, often without a `.m3u8` extension (signed
 * CDN paths such as /v/<id>/<token>), so extension-based matching alone misses
 * them. Anything that looks like player chrome (icons, ads, analytics, js/css)
 * is rejected.
 */
const PACKED_FILE_DENY_RE = /(?:\.(?:js|css|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|map)(?:$|[?#])|google|doubleclick|googletagmanager|analytics|jwpcdn\.com\/(?:libraries|player)|schema\.org)/i;

export function extractPackedConfigMedia(text, pageUrl) {
  const found = [];
  const seen = new Set();
  // Packed configs keep JS string escapes (https:\/\/host\/path), so normalise
  // before reading the values out.
  const source = String(text ?? '')
    .replace(/\\+\//g, '/')
    .replace(/\\+u0026/gi, '&')
  // Keys are unquoted in JW configs (`{file:"…"}`) and quoted elsewhere.
  for (const match of source.matchAll(/["']?\b(?:file|src|source|play_?url|video_?url|hls|m3u8)["']?\s*:\s*["']([^"']{6,2000})["']/gi)) {
    const absolute = absolutizeUrl(match[1], pageUrl);
    if (!absolute || !/^https?:/i.test(absolute) || seen.has(absolute)) continue;
    if (PACKED_FILE_DENY_RE.test(absolute)) continue;
    seen.add(absolute);
    found.push(absolute);
  }
  return found;
}

/**
 * Redirects that only exist in JavaScript or a meta refresh. Hosts such as
 * voe.sx answer HTTP 200 with a page whose only job is
 * `window.location.href = 'https://<clone>/<id>'` — a static fetch sees an
 * empty shell, so the server looked unplayable. Returns an absolute URL or null.
 */
export function extractScriptRedirect(html, pageUrl) {
  const source = String(html ?? '').replace(/\\+\//g, '/');
  const patterns = [
    /(?:window\.|document\.)?location\.(?:href\s*=\s*|replace\(\s*|assign\(\s*)["']([^"']{4,2000})["']/i,
    /(?:window\.|document\.)?location\s*=\s*["']([^"']{4,2000})["']/i,
    /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["'][^"']*url\s*=\s*([^"'>]+)["']/i,
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (!match) continue;
    const absolute = absolutizeUrl(match[1], pageUrl);
    // Never bounce back to the page we are already on, and never leave the web.
    if (!absolute || !/^https?:/i.test(absolute) || absolute === pageUrl) continue;
    return absolute;
  }

  // Redirect through a variable: `var MIRROR = 'https://…'; location.replace(MIRROR)`
  // (vidara.to and clones). Only trusted when the page really redirects.
  if (/location\.(?:replace|assign)\s*\(|location\.href\s*=|location\s*=\s*[A-Za-z_$]/i.test(source)) {
    for (const assignment of source.matchAll(
      /(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*["']([^"']{4,2000})["']/gi,
    )) {
      // Only variables that clearly hold a redirect destination.
      if (!/(?:URL|MIRROR|REDIRECT|DEST|TARGET|HOST|LOCATION|LINK)/i.test(assignment[1])) continue;
      const absolute = absolutizeUrl(assignment[2], pageUrl);
      if (absolute && /^https?:/i.test(absolute) && absolute !== pageUrl) return absolute;
    }
  }
  return null;
}

// Some hosts answer non-browser clients with a stock sample clip (voe.sx serves
// Big Buck Bunny). Reporting that as the episode would play the wrong video, so
// placeholder media is discarded and the server falls back to iframe playback.
const PLACEHOLDER_MEDIA_RE = /(?:test-videos\.co\.uk|big[_-]?buck[_-]?bunny|sample-videos\.com|placehold|dummy-video|blender\.org\/movies)/i;

const PLAYER_API_KEYS = ['streaming_url', 'stream_url', 'streamingUrl', 'video_url', 'videoUrl', 'file', 'url', 'src', 'source', 'hls', 'm3u8', 'playlist'];

/** Pull the first media-looking URL out of a JSON player response. */
export function mediaUrlsFromJson(payload, pageUrl) {
  const found = [];
  const walk = (value, depth) => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string') {
      if (!/^https?:\/\/|^\/\//.test(value)) return;
      const absolute = absolutizeUrl(value, pageUrl);
      if (absolute && !found.includes(absolute)) found.push(absolute);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(item => walk(item, depth + 1));
      return;
    }
    if (typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) {
        if (PLAYER_API_KEYS.some(candidate => candidate.toLowerCase() === key.toLowerCase())) {
          walk(nested, depth + 1);
        } else if (typeof nested === 'object') {
          walk(nested, depth + 1);
        }
      }
    }
  };
  walk(payload, 0);
  return found.filter(url => !PLACEHOLDER_MEDIA_RE.test(url));
}

/**
 * Some players fetch their stream from the host's own JSON API:
 *
 *   fetch('/api/stream', { method:'POST', body: JSON.stringify({ filecode, … }) })
 *
 * Nothing static exists to scrape, so the only way to a direct URL is to make
 * that same call. This replays it once, same-origin only, when the page itself
 * shows a POST whose body mentions a file code — and only when the site gave us
 * no other way in.
 */
export async function probePlayerApi(html, pageUrl, { timeoutMs = 8000, headers = {} } = {}) {
  const source = String(html ?? '').replace(/\\+\//g, '/');
  if (!/(?:filecode|file_code|fileCode)/i.test(source)) return null;
  if (!/method\s*:\s*["']post["']/i.test(source)) return null;

  // Endpoint: a fetch() literal, or an `apiURL = "/path"` constant.
  const fetchCall = source.match(/fetch\(\s*["']([^"']{2,200})["']/i)?.[1];
  const apiConstant = source.match(/[A-Za-z_$][\w$]*\s*=\s*["'](\/(?:[\w-]+\/)*(?:stream|video|source|play|embed)[\w-]*)["']/i)?.[1];
  const endpoint = absolutizeUrl(fetchCall || apiConstant || '', pageUrl);
  if (!endpoint || !/^https?:/i.test(endpoint)) return null;
  // Same-origin only: never POST credentials-shaped bodies to a third party.
  try {
    if (new URL(endpoint).host !== new URL(pageUrl).host) return null;
  } catch { return null; }

  const filecode = new URL(pageUrl).pathname.split('/').filter(Boolean).pop() || '';
  if (!filecode) return null;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ filecode, device: 'web', codecs: [] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    const urls = mediaUrlsFromJson(payload, pageUrl);
    return urls[0] ? { url: urls[0], endpoint } : null;
  } catch {
    return null;
  }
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
  let unpackedBytes = 0;   // diagnostics: size of decoded packed scripts
  let unpackedSample = ''; // diagnostics: decoded text (truncated), debug only
  let hops = 0;

  for (let hop = 0; hop < maxHops; hop += 1) {
    if (!current || visited.has(current)) break;
    if (Date.now() - startedAt > timeoutMs) break;
    visited.add(current);
    hops += 1;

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
    // Player pages such as JW Player hide the m3u8 in a packed script; search
    // the unpacked source as well as the raw HTML.
    const unpacked = unpackPackedScripts(html);
    unpackedBytes += unpacked.length;
    if (unpacked && unpackedSample.length < 1600) unpackedSample += unpacked.slice(0, 1600 - unpackedSample.length);
    for (const url of extractMediaUrls(unpacked ? `${html}\n${unpacked}` : html, current)) {
      if (!collected.includes(url)) collected.push(url);
    }
    // Signed CDN paths carry no extension, so also read the player's own
    // source keys out of the unpacked config.
    if (unpacked) {
      for (const url of extractPackedConfigMedia(unpacked, current)) {
        if (!collected.includes(url)) collected.push(url);
      }
    }

    // Some players only ever get their stream from the host's own JSON API
    // (vidara-style POST /api/stream). Replay it before giving up on the page.
    if (collected.length === 0 && !extractIframeSrc(html, current)) {
      const api = await probePlayerApi(html, current, {
        timeoutMs: Math.max(2000, fetchTimeoutMs - 1000),
        headers: buildRequestHeaders({ url: current, referer: hop === 0 ? referer : previousUrl, cookie, dest: 'document' }),
      });
      if (api?.url) collected.push(api.url);
    }

    // A JS/meta redirect stands in for a server-side 302 (voe.sx and friends):
    // follow it like an iframe hop when the page itself has no player.
    const scriptRedirect = collected.length === 0 ? extractScriptRedirect(html, current) : null;
    const iframeSrc = extractIframeSrc(html, current);
    if (!iframeSrc && scriptRedirect) {
      previousUrl = current;
      current = scriptRedirect;
      continue;
    }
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

  const mediaUrls = orderMediaUrls(collected.filter(url => !PLACEHOLDER_MEDIA_RE.test(url)));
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
    // Diagnostics for debugging odd hosts (`?debug=1` on /api/embed).
    diagnostics: { hops, http_status: httpStatus, unpacked_chars: unpackedBytes, unpacked_sample: unpackedSample },
  };
}
