// api/embed.js — resolve an embed/hosting page to its playable URL.
export const config = { runtime: 'edge' };

import { json, guardMethod } from '../lib/helper.js';
import { resolveEmbed, streamProxyUrl } from '../lib/embed.js';
import { BASE_URL } from '../src/config.js';

function normalizeUrl(input) {
  return input.replace(/&#038;|&amp;/gi, '&').replace(/&#x3D;|&#61;/gi, '=');
}

export default async function handler(req) {
  const guard = guardMethod(req);
  if (guard) return guard;

  try {
    const { searchParams } = new URL(req.url);
    const rawUrl   = searchParams.get('url');
    const wantJson = searchParams.get('json') === '1';
    // Dry-run diagnostics: shows what the resolver actually saw (hop count,
    // upstream status, how many bytes of packed scripts were decoded) so a
    // stubborn host can be debugged without guessing. Off unless asked for.
    const wantDebug = searchParams.get('debug') === '1';

    if (!rawUrl)
      return json({ success: false, error: 'url parameter is required' }, 400);

    let decodedUrl;
    try {
      decodedUrl = normalizeUrl(decodeURIComponent(rawUrl));
    } catch {
      decodedUrl = normalizeUrl(rawUrl);
    }

    let urlObj;
    try {
      urlObj = new URL(decodedUrl);
    } catch {
      // Relative embed paths are resolved against the configured site so
      // consumers can pass upstream paths straight through.
      try {
        urlObj = new URL(decodedUrl, `${BASE_URL}/`);
      } catch {
        return json({ success: false, error: 'Invalid url parameter — could not be resolved to a URL.' }, 400);
      }
    }

    const trid   = searchParams.get('trid')   || urlObj.searchParams.get('trid');
    const trtype = searchParams.get('trtype') || urlObj.searchParams.get('trtype');
    if (trid)   urlObj.searchParams.set('trid',   trid);
    if (trtype) urlObj.searchParams.set('trtype', trtype);

    // Optional player-page Referer for the first hop (hotlink-protected hosts
    // check where the iframe came from).
    let referer = null;
    const rawReferer = searchParams.get('referer');
    if (rawReferer) {
      try {
        const parsed = new URL(rawReferer);
        if (/^https?:$/.test(parsed.protocol)) referer = parsed.href;
      } catch { /* ignore unparseable referer */ }
    }

    const fullUrl = urlObj.toString();
    // Stay inside the serverless wall-clock limit: resolve hops are time-boxed
    // so the handler answers with what it has instead of hitting the platform
    // limit and returning a non-CORS error page.
    const resolved = await resolveEmbed(fullUrl, { timeoutMs: 20_000, fetchTimeoutMs: 10_000, referer });
    const apiBase = new URL(req.url).origin;
    const streamUrl = resolved.video_url ? streamProxyUrl(resolved.video_url, apiBase, resolved.resolved_url) : null;

    if (wantJson) {
      return json({
        parsed:       { original_url: rawUrl, cleaned_url: decodedUrl, trid, trtype },
        resolved_url: fullUrl,
        // Playable targets, also mirrored at the top level for consumers that
        // do not want to dig into `result`. Every URL is absolute.
        status:           resolved.status, // resolved | blocked | no-media | dead | unreachable
        blocked_by:       resolved.blocked_by, // cloudflare | challenge | bot-wall | rate-limit | null
        iframe_src:      resolved.iframe_src,
        video_url:       resolved.video_url,
        // CORS-safe playback URL for video_url — route hls.js / players to
        // this instead of the raw stream host (which often has no CORS).
        stream_url:      streamUrl,
        media_urls:      resolved.media_urls,
        redirect_target: resolved.redirect_target,
        ...(wantDebug ? { diagnostics: resolved.diagnostics } : {}),
        result: {
          status:           resolved.status,
          blocked_by:       resolved.blocked_by,
          iframe_src:      resolved.iframe_src,
          video_url:       resolved.video_url,
          stream_url:      streamUrl,
          media_urls:      resolved.media_urls,
          redirect_target: resolved.redirect_target,
        },
      });
    }

    // 302 straight to the playable target. Guard the redirect: an unusable
    // target must fall back to the original page instead of crashing the
    // function (Response.redirect throws on non-absolute URLs).
    const target = resolved.redirect_target || fullUrl;
    try {
      return new Response(null, {
        status: 302,
        headers: {
          'Location': target,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
        },
      });
    } catch {
      return new Response(null, {
        status: 302,
        headers: {
          'Location': fullUrl,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        },
      });
    }
  } catch (err) {
    return json({ success: false, error: 'Function crashed', message: err.message }, 500);
  }
}
