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
 */

import { absolutizeUrl } from './helper.js';
import { BROWSER_HEADERS, fetchUrl } from './scrape.js';

const MEDIA_URL_RE = /\.(?:mp4|m3u8|mkv|webm|mov)(?:$|[?#])/i;
const STREAM_HINT_RE = /(?:manifest|hls|playlist|\.m3u8)/i;

// iframes that are chrome/social widgets, not video players.
const IFRAME_DENY_RE = /(?:facebook\.com\/plugins|platform\.twitter|recaptcha|google\.com\/(?:maps|recaptcha)|gravatar|disqus|doubleclick)/i;

// Attributes that can carry the embed URL, in priority order.
const IFRAME_SRC_ATTRS = ['data-src', 'data-lazy-src', 'data-embed', 'src'];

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

/**
 * Resolve an embed page to its playable target(s).
 *
 * Returns `{ ok, status, resolved_url, iframe_src, video_url, media_urls,
 * redirect_target }`. `redirect_target` is the single best URL to hand a
 * player: the player iframe, else a direct media URL, else the page itself.
 * Never throws — a failed fetch degrades to redirecting at the original URL.
 */
export async function resolveEmbed(pageUrl) {
  const res = await fetchUrl(pageUrl, BROWSER_HEADERS);
  const fallback = {
    ok: false,
    status: res.status,
    resolved_url: pageUrl,
    iframe_src: null,
    video_url: null,
    media_urls: [],
    redirect_target: pageUrl,
  };
  if (!res.ok) return fallback;

  const html = res.text();
  const iframeSrc = extractIframeSrc(html, pageUrl);
  const mediaUrls = extractMediaUrls(html, pageUrl);
  return {
    ok: true,
    status: res.status,
    resolved_url: pageUrl,
    iframe_src: iframeSrc,
    video_url: mediaUrls[0] ?? null,
    media_urls: mediaUrls,
    redirect_target: iframeSrc || mediaUrls[0] || pageUrl,
  };
}
