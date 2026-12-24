/**
 * api/hindi.js — the Hindi-dub catalogue (AnimeSalt), and playback for one
 * episode of it.
 *
 * AnimeSalt is the only reachable source found so far that has BOTH a real
 * Hindi/Tamil/Telugu dub catalogue and mountable players, so it gets its own
 * route rather than being folded into /api/episode (different theme, different
 * server model, different playback contract).
 *
 *   GET /api/hindi?search=naruto        → grid of matching series
 *   GET /api/hindi?popular=1&page=1     → the site's own most-watched list
 *   GET /api/hindi?slug=naruto-shippuden&season=19
 *                                       → series metadata + that season's episodes
 *   GET /api/hindi?episode=naruto-shippuden-19x400
 *                                       → resolved servers (playable | gated | dead)
 *
 * Every playback answer here is `no-store`: the underlying URLs are signed and
 * bound to the IP that requested them, so a cached answer is a broken answer
 * for the next visitor.
 */
export const config = { runtime: 'edge' };

import { json, guardMethod } from '../lib/helper.js';
import {
  episodeAnimeSalt, popularAnimeSalt, resolveHindiEpisode, searchAnimeSalt, seriesAnimeSalt,
  serverStats, probeFraming, verifyPlayback,
} from '../lib/animesalt.js';

function noStore(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    },
  });
}

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  const { searchParams, origin } = new URL(request.url);
  const search = (searchParams.get('search') || '').trim();
  const slug = (searchParams.get('slug') || '').trim();
  const episode = (searchParams.get('episode') || '').trim();
  const popular = searchParams.get('popular');
  const title = (searchParams.get('title') || '').trim();
  const page = Math.max(1, Math.floor(Number(searchParams.get('page') || 1)) || 1);

  try {
    /* --------------------------------- grid -------------------------------- */
    if (!slug && !episode && (search || popular)) {
      const result = search
        ? await searchAnimeSalt(search, {})
        : await popularAnimeSalt({ page });
      return json({
        success: true,
        data: { items: result.items, mode: search ? 'search' : 'popular', query: search || null, page: result.page || page },
        stats: { count: result.items.length, source: 'animesalt' },
      });
    }

    /* --------------------- another catalogue → this one --------------------- */
    // "This Tooniboy episode, but on AnimeSalt": title → series → <slug>-<s>x<e>.
    // Always 200 — an unmatched title is an answer (with candidates), not a
    // failure, and the site renders the difference.
    if (title && !slug) {
      const result = await resolveHindiEpisode({
        title,
        season: searchParams.get('season'),
        episode: searchParams.get('episode'),
      });
      return json({
        success: true,
        data: result,
        stats: { matched: result.episodeSlug ? 1 : 0, source: 'animesalt' },
      });
    }

    /* -------------------------------- series ------------------------------- */
    if (slug) {
      const season = Number(searchParams.get('season') || 0) || undefined;
      const series = await seriesAnimeSalt(slug, { season });
      return json({
        success: true,
        data: {
          ...series,
          // Season navigation for the UI: one button per season, first one
          // already expanded so the page is never empty.
          seasons: series.seasonList.map(item => ({
            number: item.season,
            href: `#/hindi?slug=${encodeURIComponent(slug)}&season=${item.season}`,
          })),
        },
        stats: {
          seasonCount: series.seasonList.length,
          episodeCount: series.episodes.length,
          languages: series.languages,
          source: 'animesalt',
        },
      });
    }

    /* ------------------------------- playback ------------------------------ */
    if (episode) {
      if (!/\d+x\d+/i.test(episode)) {
        return json({
          success: false,
          error: 'That is not an episode slug.',
          hint: 'Use ?episode=<series>-<season>x<episode> (e.g. naruto-shippuden-19x400), or ?title=&season=&episode=3 to resolve one by title.',
        }, 400);
      }
      const result = await episodeAnimeSalt(episode, {
        proxyBase: origin,
        debug: searchParams.get('debug') === '1',
      });
      const stats = serverStats(result.servers);

      // `?verify=1`: play what we just handed out. The manifest is signed for
      // this machine, so only this machine can answer the question.
      if (searchParams.get('verify') === '1') {
        await Promise.all(result.servers.map(async (server) => {
          if (server.playback === 'stream') server.verify = await verifyPlayback(server);
          if (server.playback === 'iframe') server.verify = await probeFraming(server.src);
        }));
      }
      return noStore({
        success: true,
        data: {
          ...result,
          // The honest sentence for the panel: how much of this episode can
          // actually be played right now, and why not when it cannot.
          summary: stats.playable
            ? `${stats.playable} of ${stats.total} source(s) resolved to direct video`
            : stats.gated
              ? 'Language tracks are behind a URL shortener; no direct video on this episode'
              : 'No source on this episode resolved to direct video',
        },
        stats: { ...stats, source: 'animesalt' },
      });
    }

    return json({
      success: false,
      error: 'Nothing to do.',
      hint: 'Use ?search=<title>, ?popular=1, ?slug=<series>&season=<n>, or ?episode=<slug-SxE>.',
    }, 400);
  } catch (error) {
    const status = Number(error?.status) || 0;
    const challenge = error?.kind === 'challenge';
    return noStore({
      success: false,
      error: challenge
        ? 'AnimeSalt answered with a Cloudflare challenge.'
        : (error?.message || 'AnimeSalt request failed.'),
      hint: challenge
        ? 'Cloudflare bot-fight challenges datacenter IPs. Set ANIMESALT_PROXY to a Cloudflare Worker that forwards to animesalt.cx — Workers are never challenged.'
        : status === 404
          ? 'That slug or series does not exist on AnimeSalt.'
          : undefined,
      upstreamStatus: status || null,
      kind: error?.kind || null,
    }, challenge ? 502 : status === 404 ? 404 : 502);
  }
}
