/**
 * api/stream.js — CORS media proxy for playable streams.
 *
 * Stream hosts (Vidmoly/VMPX, file hosts, CDNs) routinely serve HLS manifests
 * and video segments WITHOUT `Access-Control-Allow-Origin`, so browsers refuse
 * to hand them to hls.js / fetch() even though <video src> would work. This
 * endpoint fetches the media server-side and re-sends it with
 * `Access-Control-Allow-Origin: *`, so frontend players can use it directly.
 *
 * HLS manifests (.m3u8) are rewritten: every URI inside — segment lines,
 * variant playlists, `#EXT-X-KEY` / `#EXT-X-MAP` / `#EXT-X-MEDIA` URI
 * attributes — is rewritten to route back through this proxy, so the whole
 * tree works cross-origin once the player starts from /api/stream.
 *
 * GET /api/stream?url=<absolute media URL>
 *
 * Safety rails: http(s) only, no credentials in the URL, no private /
 * loopback / link-local / metadata hosts (SSRF), and the target must look
 * like a media resource (m3u8/ts/mp4/m4s/… or an /hls/ path) — this is not a
 * generic open proxy. Request `Range` headers are forwarded for seeking.
 */

export const config = { runtime: 'edge' };

import { json, guardMethod, absolutizeUrl } from '../lib/helper.js';
import { BROWSER_HEADERS } from '../lib/scrape.js';

const PROXY_PATH = '/api/stream';
const FETCH_TIMEOUT_MS = 25_000;

// Only media-shaped URLs may be proxied (path or query ends in a media ext).
const MEDIA_URL_RE = /\.(?:m3u8|ts|mp4|m4s|aac|mp3|ogg|ogv|webm|mkv|mov|vtt|srt|3gp|f4m|ism)(?:$|[?#])/i;
// HLS delivery paths without a clean extension (…/hls2/…/master.m3u8 still
// matches MEDIA_URL_RE; this catches manifest-style endpoints too).
const MEDIA_PATH_HINT_RE = /\/hls\b|manifest|playlist|\.ism\b/i;

const PLAYLIST_RE = /\.m3u8(?:$|[?#])/i;
const PLAYLIST_CONTENT_TYPE_RE = /mpegurl|m3u8/i;

// Headers worth relaying to the client on pass-through responses.
const PASSTHROUGH_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

/** True for loopback / private / link-local / metadata hosts (SSRF guard). */
export function isBlockedHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return true;

  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some(n => n > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;                       // 0/8, 10/8, loopback
    if (a === 169 && b === 254) return true;                                 // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;                        // 172.16/12
    if (a === 192 && b === 168) return true;                                 // 192.168/16
    if (a === 100 && b >= 64 && b <= 127) return true;                       // carrier-grade NAT
    if (a >= 224) return true;                                               // multicast / reserved
    return false;
  }

  // IPv6 literals — reject loopback, link-local, unique-local, unspecified.
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    if (/^f[cd]/.test(host)) return true;                                    // unique-local fc00::/7
    if (/^fe[89ab]/.test(host)) return true;                                 // link-local fe80::/10
    if (host.startsWith('::ffff:')) return isBlockedHost(host.slice(7));     // IPv4-mapped
    return false;
  }
  return false;
}

/** Absolute URL for a manifest URI (relative or absolute) and the proxy wrap. */
function wrapUri(uri, manifestUrl, apiBase) {
  const abs = absolutizeUrl(uri, manifestUrl);
  if (!abs || !/^https?:\/\//i.test(abs)) return null;
  return `${apiBase}${PROXY_PATH}?url=${encodeURIComponent(abs)}`;
}

/**
 * Rewrite an HLS manifest so every URI inside routes through the proxy.
 * Handles plain URI lines (segments, variant playlists) and URI="…"
 * attributes (#EXT-X-KEY / #EXT-X-MAP / #EXT-X-MEDIA / I-FRAME-STREAM-INF).
 */
export function rewriteManifest(text, manifestUrl, apiBase) {
  return String(text).split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      if (!/URI=/i.test(line)) return line;
      return line.replace(/URI="([^"]*)"/gi, (match, uri) => {
        const wrapped = wrapUri(uri, manifestUrl, apiBase);
        return wrapped ? `URI="${wrapped}"` : match;
      });
    }
    const wrapped = wrapUri(trimmed, manifestUrl, apiBase);
    return wrapped ?? line;
  }).join('\n');
}

function apiBaseOf(requestUrl) {
  const url = new URL(requestUrl);
  return `${url.protocol}//${url.host}`;
}

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const requestUrl = new URL(request.url);
    const raw = requestUrl.searchParams.get('url');
    if (!raw) return json({ success: false, error: 'url parameter is required. Pass an absolute media URL (m3u8/ts/mp4/…).' }, 400);

    let target;
    try {
      target = new URL(raw);
    } catch {
      return json({ success: false, error: 'Invalid url — expected an absolute media URL.' }, 400);
    }
    if (!/^https?:$/.test(target.protocol) || target.username || target.password) {
      return json({ success: false, error: 'Only http(s) URLs without embedded credentials can be proxied.' }, 400);
    }
    if (isBlockedHost(target.hostname)) {
      return json({ success: false, error: 'Host not allowed.' }, 400);
    }
    if (!MEDIA_URL_RE.test(target.href) && !MEDIA_PATH_HINT_RE.test(target.pathname)) {
      return json({ success: false, error: 'Only media URLs (m3u8/ts/mp4/m4s/…) can be proxied.' }, 400);
    }

    const upstreamHeaders = { ...BROWSER_HEADERS };
    const range = request.headers.get('range');
    if (range) upstreamHeaders.Range = range;

    const upstream = await fetch(target.href, {
      method: 'GET',
      headers: upstreamHeaders,
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    const contentType = upstream.headers.get('content-type') || '';
    const isPlaylist = PLAYLIST_RE.test(target.href) || PLAYLIST_CONTENT_TYPE_RE.test(contentType);

    const outHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    };

    if (isPlaylist) {
      const text = await upstream.text();
      const manifestUrl = upstream.url || target.href;
      outHeaders['Content-Type'] = 'application/vnd.apple.mpegurl';
      outHeaders['Cache-Control'] = 'public, max-age=60';
      return new Response(rewriteManifest(text, manifestUrl, apiBaseOf(request.url)), {
        status: upstream.status,
        headers: outHeaders,
      });
    }

    outHeaders['Cache-Control'] = 'public, max-age=3600';
    for (const name of PASSTHROUGH_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) outHeaders[name] = value;
    }
    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  } catch (error) {
    return json({ success: false, error: `Stream proxy failed: ${error?.message || 'upstream fetch error'}` }, 502);
  }
}
