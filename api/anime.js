// api/anime.js — AniList-backed anime with TMDB/Tooniboy-shaped seasons, and
// AIOStreams-backed playback for a single `anilist:<id>:<episode>`.
export const config = { runtime: 'edge' };

import { json, guardMethod } from '../lib/helper.js';
import {
  browseAnime, buildSeasonGraph, episodesFor, loadGraph, normalizeAnime, resolveTitle,
} from '../lib/anilist.js';
import { DEFAULT_INSTANCE, fetchStreams, normalizeStreams } from '../lib/aiostreams.js';

/** A Tooniboy series page → its title/year/episode count, for title matching. */
async function seriesHint(origin, slug) {
  const res = await fetch(`${origin}/api/series?slug=${encodeURIComponent(slug)}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  const data = body?.data || body;
  if (!data) return null;
  const episodes = Number(data.stats?.episodesCount || data.episodes?.length || 0) || null;
  return {
    title: data.seriesTitle || data.title || null,
    year: data.year || null,
    episodes,
  };
}

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  const { searchParams, origin } = new URL(request.url);
  const anilistId = Number(searchParams.get('anilist') || searchParams.get('id') || 0);
  const episodeParam = searchParams.get('episode');

  try {
    /* ------------------------------- browse -------------------------------- */
    // `?popular=1` or `?search=<title>`: the grid behind #/anime, so AIOStreams
    // playback is reachable without already knowing an AniList id.
    const searchTerm = (searchParams.get('search') || '').trim();
    const popular = searchParams.get('popular');
    if (!anilistId && (searchTerm || popular)) {
      const items = await browseAnime({
        search: searchTerm,
        page: Math.max(1, Math.floor(Number(searchParams.get('page') || 1)) || 1),
        perPage: Math.min(50, Math.max(1, Math.floor(Number(searchParams.get('perPage') || 24)) || 24)),
      });
      return json({
        success: true,
        data: { items, mode: searchTerm ? 'search' : 'popular', query: searchTerm || null },
        stats: { count: items.length },
      });
    }

    /* ------------------------------ playback ------------------------------ */
    if (anilistId && episodeParam !== null && episodeParam !== '') {
      const episode = Number(episodeParam);
      if (!Number.isInteger(episode) || episode < 1) {
        return json({ success: false, error: 'Episode must be 1 or greater.' }, 400);
      }
      const instance = searchParams.get('instance') || process.env.AIOSTREAMS_INSTANCE || DEFAULT_INSTANCE;
      const configId = searchParams.get('config') || process.env.AIOSTREAMS_CONFIG || '';
      const type = searchParams.get('type') === 'movie' ? 'movie' : 'series';

      if (!configId) {
        return json({
          success: false,
          error: 'No AIOStreams configuration on this deployment.',
          hint: 'Set AIOSTREAMS_CONFIG (the configuration id from your AIOStreams instance) and optionally AIOSTREAMS_INSTANCE.',
          streamId: type === 'movie' ? `anilist:${anilistId}` : `anilist:${anilistId}:${episode}`,
          instance,
        }, 400);
      }

      const { url, payload } = await fetchStreams({ instance, config: configId, anilistId, episode, type });
      const normalized = normalizeStreams(payload, { origin, instance });
      return json({
        success: true,
        data: {
          anilistId,
          episode: type === 'movie' ? null : episode,
          type,
          streamId: type === 'movie' ? `anilist:${anilistId}` : `anilist:${anilistId}:${episode}`,
          instance,
          resolvedVia: url.replace(/\/stremio\/[^/]+\//, '/stremio/<config>/'),
          servers: normalized.servers,
          needsDebrid: normalized.needsDebrid,
        },
        stats: normalized.stats,
      });
    }

    /* ------------------------- episodes of one season ---------------------- */
    if (anilistId && searchParams.get('episodes') === '1') {
      const { nodes, rootId } = await loadGraph(anilistId);
      const graph = buildSeasonGraph(nodes, rootId);
      const season = graph.seasons.find((s) => s.anilistId === Number(anilistId)) || graph.seasons[0];
      const episodes = episodesFor(season);
      return json({
        success: true,
        data: { anilistId: season?.anilistId ?? anilistId, title: season?.title ?? null, episodes },
        stats: { episodeCount: episodes.length },
      });
    }

    /* ------------------------------- the tree ----------------------------- */
    let resolvedId = anilistId;
    let matched = null;

    if (!resolvedId) {
      const slug = searchParams.get('slug');
      const explicitTitle = searchParams.get('title');
      const hint = slug ? await seriesHint(origin, slug).catch(() => null) : null;
      const title = explicitTitle || hint?.title;
      if (!title) {
        return json({
          success: false,
          error: 'Pass ?anilist=<id>, ?slug=<series-slug> or ?title=<series title>.',
        }, 400);
      }
      const found = await resolveTitle({
        title,
        year: Number(searchParams.get('year') || hint?.year || 0) || null,
        episodes: Number(searchParams.get('episodes') || hint?.episodes || 0) || null,
      });
      if (!found) {
        return json({
          success: false,
          error: `AniList has no confident match for “${title}”.`,
          candidates: [],
        }, 404);
      }
      resolvedId = found.id;
      matched = { title, anilistId: found.id, anilistTitle: found.media.title };
    }

    const { nodes, rootId } = await loadGraph(resolvedId);
    const graph = buildSeasonGraph(nodes, rootId);
    const payload = normalizeAnime(nodes.get(rootId), graph);

    return json({
      success: true,
      data: {
        ...payload,
        matched,
        seasons: payload.seasons.map((season) => ({
          ...season,
          streamBase: `anilist:${season.anilistId}`,
          episodeList: episodesFor({ ...season, episodes: season.episodes ?? season.announcedEpisodes }),
        })),
      },
      stats: {
        seasonCount: payload.seasonCount,
        specialCount: payload.specialCount,
        totalEpisodes: payload.seasons.reduce((sum, s) => sum + (s.episodes || 0), 0),
      },
    });
  } catch (err) {
    return json({
      success: false,
      error: err.message,
      ...(searchParams.get('debug') === '1' && err.details ? { debug: err.details } : {}),
    }, err.status || 500);
  }
}
