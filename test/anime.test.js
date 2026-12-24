/**
 * test/anime.test.js — the season-splitting rules, without a network.
 *
 * AniList gives one entry per season; TMDB/Tooniboy give one series with a
 * season list. These tests pin the mapping between the two, plus the way an
 * AIOStreams answer is turned into servers the player can mount.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildSeasonGraph, clearAnilistCache, episodesFor, normalizeAnime, normalizeTitle, pickBestMatch, trimNode,
} from '../lib/anilist.js';
import {
  languagesOf, normalizeStreams, qualityOf, streamUrlFor,
} from '../lib/aiostreams.js';

/* --------------------------------- fixtures ------------------------------- */

const node = (id, title, { format = 'TV', episodes = 12, year = 2002, relations = [], extra = {} } = {}) => trimNode({
  id,
  type: 'ANIME',
  format,
  status: 'FINISHED',
  episodes,
  seasonYear: year,
  startDate: { year, month: 10, day: 3 },
  title: { romaji: title, english: title, native: null },
  coverImage: { large: `https://img.example/${id}.jpg` },
  streamingEpisodes: [],
  relations: { edges: relations.map(({ type, node: target }) => ({ relationType: type, node: { ...target, relations: undefined } })) },
  ...extra,
});

/* Naruto (20) → Shippuden (1735) → Boruto (34566), plus a movie and an OVA. */
const naruto = node(20, 'Naruto', {
  episodes: 220,
  year: 2002,
  relations: [
    { type: 'SEQUEL', node: { id: 1735, format: 'TV', episodes: 500, seasonYear: 2007, startDate: { year: 2007, month: 2, day: 15 }, title: { romaji: 'Naruto: Shippuden', english: 'Naruto: Shippuden' }, coverImage: { large: 'https://img.example/1735.jpg' } } },
    { type: 'SIDE_STORY', node: { id: 16870, format: 'MOVIE', episodes: 1, seasonYear: 2014, startDate: { year: 2014, month: 12, day: 6 }, title: { romaji: 'The Last: Naruto the Movie', english: 'The Last: Naruto the Movie' }, coverImage: { large: 'https://img.example/16870.jpg' } } },
    { type: 'SIDE_STORY', node: { id: 4437, format: 'OVA', episodes: 1, seasonYear: 2003, startDate: { year: 2003, month: 12, day: 31 }, title: { romaji: 'Naruto: Takigakure no Shitou', english: 'Naruto: Takigakure no Shitou' }, coverImage: { large: 'https://img.example/4437.jpg' } } },
  ],
});

const shippuden = node(1735, 'Naruto: Shippuden', {
  episodes: 500,
  year: 2007,
  extra: { startDate: { year: 2007, month: 2, day: 15 } },
  relations: [
    { type: 'PREQUEL', node: { id: 20, format: 'TV', episodes: 220, seasonYear: 2002, startDate: { year: 2002, month: 10, day: 3 }, title: { romaji: 'Naruto', english: 'Naruto' }, coverImage: { large: 'https://img.example/20.jpg' } } },
    { type: 'SEQUEL', node: { id: 34566, format: 'TV', episodes: 293, seasonYear: 2017, startDate: { year: 2017, month: 4, day: 5 }, title: { romaji: 'Boruto', english: 'Boruto: Naruto Next Generations' }, coverImage: { large: 'https://img.example/34566.jpg' } } },
  ],
});

const boruto = node(34566, 'Boruto: Naruto Next Generations', {
  episodes: 293,
  year: 2017,
  extra: { startDate: { year: 2017, month: 4, day: 5 } },
  relations: [
    { type: 'PREQUEL', node: { id: 1735, format: 'TV', episodes: 500, seasonYear: 2007, startDate: { year: 2007, month: 2, day: 15 }, title: { romaji: 'Naruto: Shippuden', english: 'Naruto: Shippuden' }, coverImage: { large: 'https://img.example/1735.jpg' } } },
  ],
});

const movie = node(16870, 'The Last: Naruto the Movie', { format: 'MOVIE', episodes: 1, year: 2014, extra: { startDate: { year: 2014, month: 12, day: 6 } } });
const ova = node(4437, 'Naruto: Takigakure no Shitou', { format: 'OVA', episodes: 1, year: 2003 });

const universe = () => new Map([
  [20, naruto], [1735, shippuden], [34566, boruto], [16870, movie], [4437, ova],
]);

/* ---------------------------------- seasons -------------------------------- */

test('landing on any season shows the whole run, TMDB-style', () => {
  const fromFirst = buildSeasonGraph(universe(), 20);
  const fromMiddle = buildSeasonGraph(universe(), 1735);
  const fromLast = buildSeasonGraph(universe(), 34566);

  for (const graph of [fromFirst, fromMiddle, fromLast]) {
    assert.deepEqual(graph.seasons.map((s) => s.anilistId), [20, 1735, 34566]);
    assert.deepEqual(graph.seasons.map((s) => s.number), [1, 2, 3], 'numbered like a season selector wants');
    assert.deepEqual(graph.seasons.map((s) => s.episodes), [220, 500, 293]);
  }

  assert.equal(fromMiddle.seasons.find((s) => s.isCurrent).number, 2, 'the visited entry stays marked');
});

test('movies and OVAs are specials, never seasons', () => {
  const graph = buildSeasonGraph(universe(), 20);
  assert.equal(graph.seasons.length, 3);
  const specials = graph.specials.map((s) => s.anilistId).sort((a, b) => a - b);
  assert.deepEqual(specials, [4437, 16870]);
  assert.ok(graph.specials.every((s) => ['MOVIE', 'OVA'].includes(s.format)));
});

test('a relation cycle cannot hang the walk', () => {
  const a = node(1, 'A', { relations: [{ type: 'SEQUEL', node: { id: 2, format: 'TV', episodes: 1, startDate: { year: 2000 }, title: { romaji: 'B' } } }] });
  const b = node(2, 'B', { relations: [{ type: 'SEQUEL', node: { id: 1, format: 'TV', episodes: 1, startDate: { year: 1999 }, title: { romaji: 'A' } } }] });
  const graph = buildSeasonGraph(new Map([[1, a], [2, b]]), 1);
  assert.deepEqual(graph.seasons.map((s) => s.anilistId), [1, 2]);
});

test('missing neighbours and empty graphs return something renderable', () => {
  const lonely = node(9, 'Lonely', { relations: [{ type: 'SEQUEL', node: { id: 404, format: 'TV', episodes: 12 } }] });
  const graph = buildSeasonGraph(new Map([[9, lonely]]), 9);
  assert.equal(graph.seasons.length, 1);
  assert.deepEqual(buildSeasonGraph(new Map(), 1), { seasons: [], specials: [], rootId: 1 });
});

test('an ongoing season only offers the episodes that have aired', () => {
  const airing = node(5, 'Airing', { episodes: 12, extra: { nextAiringEpisode: { episode: 5, airingAt: 1, timeUntilAiring: 1 } } });
  const [season] = buildSeasonGraph(new Map([[5, airing]]), 5).seasons;
  assert.equal(season.episodes, 4, '4 aired of 12 announced');
  assert.equal(season.announcedEpisodes, 12);
  assert.equal(season.airing, true);
  assert.equal(episodesFor(season).length, 4);
});

/* -------------------------------- the payload ------------------------------ */

test('the payload carries a season list and episode ids a player can use', () => {
  const graph = buildSeasonGraph(universe(), 20);
  const payload = normalizeAnime(naruto, graph);

  assert.equal(payload.id, 'anilist:20');
  assert.equal(payload.seasonCount, 3);
  assert.equal(payload.specialCount, 2);
  assert.equal(payload.title, 'Naruto');
  assert.equal(payload.rating, null, 'no averageScore in this fixture');
  assert.deepEqual(payload.seasons.map((s) => s.number), [1, 2, 3]);
  assert.ok(payload.seasons.every((s) => s.image && s.anilistId));

  const episodes = payload.episodes;
  assert.equal(episodes.length, 220);
  assert.equal(episodes[0].number, 1);
  assert.equal(episodes[0].streamId, 'anilist:20:1');
  assert.equal(episodes[219].streamId, 'anilist:20:220');
});

test('episode titles come from the upstream list when it has them', () => {
  const season = { anilistId: 20, episodes: 3, episodeTitles: ['Enter: Naruto Uzumaki!', 'My Name is Konohamaru!'] };
  const episodes = episodesFor(season);
  assert.deepEqual(episodes.map((e) => e.title), ['Enter: Naruto Uzumaki!', 'My Name is Konohamaru!', 'Episode 3']);
});

/* ------------------------------ title matching ----------------------------- */

test('a Tooniboy title lands on the right AniList entry', () => {
  const candidates = [
    { id: 34566, title: { romaji: 'Boruto: Naruto Next Generations', english: 'Boruto: Naruto Next Generations' }, episodes: 293, seasonYear: 2017, format: 'TV' },
    { id: 20, title: { romaji: 'Naruto', english: 'Naruto' }, episodes: 220, seasonYear: 2002, format: 'TV' },
    { id: 1735, title: { romaji: 'Naruto: Shippuden', english: 'Naruto: Shippuden' }, episodes: 500, seasonYear: 2007, format: 'TV' },
  ];

  assert.equal(pickBestMatch(candidates, { title: 'Naruto' }).id, 20);
  assert.equal(pickBestMatch(candidates, { title: 'Naruto Shippuden' }).id, 1735);
  assert.equal(pickBestMatch(candidates, { title: 'Naruto Shippuden', episodes: 500 }).id, 1735);
  assert.equal(pickBestMatch(candidates, { title: 'Naruto (Hindi)' }).id, 20, 'language suffixes are ignored');
  assert.equal(pickBestMatch(candidates, { title: 'One Piece' }), null, 'a wrong answer is worse than none');
  assert.equal(pickBestMatch([], { title: 'Naruto' }), null);
});

test('season and part suffixes are stripped before matching', () => {
  assert.equal(normalizeTitle('Attack on Titan Season 4 Part 2'), 'attack on titan');
  assert.equal(normalizeTitle('Jujutsu Kaisen 2nd Season'), 'jujutsu kaisen 2nd');
  assert.equal(normalizeTitle('Naruto [Hindi Dub]'), 'naruto');
});

/* -------------------------------- AIOStreams ------------------------------- */

const aioPayload = {
  streams: [
    {
      name: '[TorBox] 1080p',
      description: 'Naruto S01E01\n1080p | Hindi | WEB-DL',
      infoHash: 'abc123',
      behaviorHints: { filename: 'Naruto.S01E01.1080p.Hindi.WEB-DL.mkv' },
    },
    {
      name: '[TB+] 480p',
      description: 'Naruto S01E01 480p English',
      url: 'https://cdn.example/hls/naruto/1/master.m3u8',
      behaviorHints: { filename: 'Naruto.S01E01.480p.ENG.m3u8' },
    },
    {
      name: '[TB+] 2160p',
      description: 'Naruto S01E01 2160p Hindi Multi',
      url: 'https://cdn.example/hls/naruto/1/4k.m3u8',
    },
    {
      name: 'External host',
      description: 'Stream on the host site',
      externalUrl: 'https://player.example/e/xyz',
    },
  ],
};

test('only real media becomes a stream server, and Hindi sorts first', () => {
  const { servers, stats, needsDebrid } = normalizeStreams(aioPayload, { origin: 'https://api.example' });

  assert.equal(stats.total, 4);
  assert.equal(stats.torrents, 1);
  assert.equal(stats.hindi, 2);
  assert.equal(needsDebrid, false);

  const streams = servers.filter((s) => s.playback === 'stream');
  assert.equal(streams.length, 2);
  assert.deepEqual(streams.map((s) => s.quality), ['2160p', '480p'], 'Hindi 2160p beats English 480p');
  assert.ok(streams.every((s) => s.status === 'resolved'));

  assert.match(servers[0].streamUrl, /^https:\/\/api\.example\/api\/stream\?url=/);
  assert.equal(decodeURIComponent(servers[0].streamUrl.split('url=')[1]), 'https://cdn.example/hls/naruto/1/4k.m3u8');
});

test('an infoHash is reported as a torrent, not dressed up as a player', () => {
  const torrent = normalizeStreams({ streams: [aioPayload.streams[0]] }).servers[0];
  assert.equal(torrent.status, 'torrent');
  assert.equal(torrent.playback, null, 'a browser page cannot play a magnet');
  assert.match(torrent.originalSrc, /^magnet:\?xt=urn:btih:abc123$/);

  const onlyTorrents = normalizeStreams({ streams: [aioPayload.streams[0]] });
  assert.equal(onlyTorrents.needsDebrid, true, 'this is the "add debrid" signal');
});

test('external pages stay mountable as embeds', () => {
  const embed = normalizeStreams({ streams: [aioPayload.streams[3]] }).servers[0];
  assert.equal(embed.playback, 'iframe');
  assert.equal(embed.src, 'https://player.example/e/xyz');
});

test('quality and language are read off whatever the addon says', () => {
  assert.equal(qualityOf('[TB+] 4K HDR'), '2160p');
  assert.equal(qualityOf('1080p WEB-DL'), '1080p');
  assert.equal(qualityOf('no idea'), null);
  assert.deepEqual(languagesOf('Naruto Hindi Dub'), ['Hindi']);
  assert.deepEqual(languagesOf('Multi audio 1080p'), ['Multi-audio']);
  assert.deepEqual(languagesOf('Taiwanese'), [], 'no false-positive language tags');
});

test('the stream URL is the id shape AIOStreams actually parses', () => {
  const url = streamUrlFor({ instance: 'https://aio.example/', config: 'cfg-1', anilistId: 20, episode: 3 });
  assert.equal(url, 'https://aio.example/stremio/cfg-1/stream/series/anilist:20:3.json',
    'anilist ids take an episode, never a season — one entry is one season');

  const movieUrl = streamUrlFor({ instance: 'https://aio.example', config: 'cfg-1', anilistId: 20, type: 'movie' });
  assert.equal(movieUrl, 'https://aio.example/stremio/cfg-1/stream/movie/anilist:20.json');

  // Some instances hand out a two-segment config, and people paste the whole
  // manifest URL. Both have to survive, or every lookup 404s.
  const multi = streamUrlFor({ instance: 'https://aio.example', config: 'abc-123/eyJpIjoieCJ9', anilistId: 20, episode: 3 });
  assert.equal(multi, 'https://aio.example/stremio/abc-123/eyJpIjoieCJ9/stream/series/anilist:20:3.json',
    'slashes in a config are path, not something to percent-encode into one segment');

  const pasted = streamUrlFor({
    instance: 'https://wrong.example',
    config: 'https://aio.example/stremio/abc-123/manifest.json',
    anilistId: 20,
    episode: 3,
  });
  assert.equal(pasted, 'https://aio.example/stremio/abc-123/stream/series/anilist:20:3.json',
    'a pasted manifest URL brings its own host and drops manifest.json');
});

/* ------------------------- the handler, end to end ------------------------ */

/* Raw AniList shapes (relations as `edges`), which the handler must consume. */
const rawMedia = (id, title, { format = 'TV', episodes = 12, year = 2002, start = null, relations = [], nextAiringEpisode = null, streamingEpisodes = [] } = {}) => ({
  id,
  type: 'ANIME',
  format,
  status: 'FINISHED',
  episodes,
  seasonYear: year,
  startDate: start || { year, month: 10, day: 3 },
  averageScore: 84,
  description: 'A ninja &amp; his dream.<br>Second line.',
  genres: ['Action'],
  title: { romaji: title, english: title, native: null },
  coverImage: { extraLarge: `https://img.example/${id}-xl.jpg`, large: `https://img.example/${id}.jpg` },
  bannerImage: null,
  studios: { nodes: [{ name: 'Pierrot' }] },
  nextAiringEpisode,
  streamingEpisodes,
  relations: {
    edges: relations.map(({ type, node }) => ({ relationType: type, node })),
  },
});

const RAW = {};
const rel = (id, title, opts) => ({ id, format: opts.format || 'TV', episodes: opts.episodes, seasonYear: opts.year, startDate: opts.start, title: { romaji: title, english: title }, coverImage: { large: `https://img.example/${id}.jpg` } });

RAW[20] = rawMedia(20, 'Naruto', {
  episodes: 220, year: 2002,
  relations: [
    { type: 'SEQUEL', node: rel(1735, 'Naruto: Shippuden', { episodes: 500, year: 2007, start: { year: 2007, month: 2, day: 15 } }) },
    { type: 'SIDE_STORY', node: rel(16870, 'The Last: Naruto the Movie', { format: 'MOVIE', episodes: 1, year: 2014, start: { year: 2014, month: 12, day: 6 } }) },
  ],
});
RAW[1735] = rawMedia(1735, 'Naruto: Shippuden', {
  episodes: 500, year: 2007, start: { year: 2007, month: 2, day: 15 },
  relations: [
    { type: 'PREQUEL', node: rel(20, 'Naruto', { episodes: 220, year: 2002, start: { year: 2002, month: 10, day: 3 } }) },
    { type: 'SEQUEL', node: rel(34566, 'Boruto: Naruto Next Generations', { episodes: 293, year: 2017, start: { year: 2017, month: 4, day: 5 } }) },
    // AniList relation edges point at the manga too. Asking for these as anime
    // is a 404 that, batched, used to null the entire response.
    { type: 'ADAPTATION', node: rel(30011, 'Naruto (manga)', { format: 'MANGA', episodes: null, year: 1999 }) },
    { type: 'ADAPTATION', node: rel(999999, 'A dangling id', { format: 'MANGA', episodes: null, year: 2000 }) },
  ],
});
RAW[30011] = { id: 30011, type: 'MANGA', format: 'MANGA', status: 'FINISHED', chapters: 700, seasonYear: 1999, title: { romaji: 'Naruto', english: 'Naruto' }, coverImage: { large: 'https://img.example/30011.jpg' } };
RAW[34566] = rawMedia(34566, 'Boruto: Naruto Next Generations', {
  episodes: 293, year: 2017, start: { year: 2017, month: 4, day: 5 },
  relations: [{ type: 'PREQUEL', node: rel(1735, 'Naruto: Shippuden', { episodes: 500, year: 2007, start: { year: 2007, month: 2, day: 15 } }) }],
});
RAW[16870] = rawMedia(16870, 'The Last: Naruto the Movie', { format: 'MOVIE', episodes: 1, year: 2014, start: { year: 2014, month: 12, day: 6 } });

/* A miniature GraphQL field projector. The stub used to hand back every field
 * of a fixture no matter what was asked, which is how a query that overran
 * AniList's complexity ceiling passed the suite. Now a query only gets the
 * fields it names — ask for too much and the request is a *cheaper* one than
 * production, ask for too little and the payload comes back missing values. */
function parseSelection(selection) {
  const fields = [];
  let i = 0;
  while (i < selection.length) {
    const char = selection[i];
    if (/[\s,{}]/.test(char)) { i++; continue; }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(selection.slice(i));
    if (!name) { i++; continue; }
    i += name[0].length;
    while (selection[i] === ' ') i++;
    if (selection[i] === '(') {
      let depth = 0;
      do { if (selection[i] === '(') depth++; else if (selection[i] === ')') depth--; i++; } while (i < selection.length && depth > 0);
    }
    while (/\s/.test(selection[i] || '')) i++;
    let sub = null;
    if (selection[i] === '{') {
      let depth = 0;
      const start = i + 1;
      do { if (selection[i] === '{') depth++; else if (selection[i] === '}') depth--; i++; } while (i < selection.length && depth > 0);
      sub = selection.slice(start, i - 1);
    }
    fields.push({ name: name[0], sub });
  }
  return fields;
}

function project(value, selection) {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map((entry) => project(entry, selection));
  const out = {};
  for (const field of parseSelection(selection)) {
    out[field.name] = field.sub ? project(value[field.name], field.sub) : value[field.name];
  }
  return out;
}

/** Every `[alias:]Media(...) { … }` block in a query, with its selection. */
function mediaBlocks(query) {
  const blocks = [];
  const re = /Media\s*\(([^)]*)\)\s*\{/g;
  let match;
  while ((match = re.exec(query))) {
    let depth = 0;
    let i = match.index + match[0].length - 1;
    const start = i;
    do { if (query[i] === '{') depth++; else if (query[i] === '}') depth--; i++; } while (i < query.length && depth > 0);
    const alias = /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*$/.exec(query.slice(0, match.index));
    const id = /id:\s*(\d+|\$id)/.exec(match[1]);
    blocks.push({ alias: alias?.[1] || null, idParam: id?.[1] || null, selection: query.slice(start + 1, i - 1) });
  }
  return blocks;
}

const jsonResponse = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** Replaces global fetch for one test: AniList GraphQL, AIOStreams, and this
 *  API's own /api/series (used by ?slug=). */
function stubNetwork({ aio = null, series = null } = {}) {
  // The loader caches answers per process; one test's fixtures must not leak
  // into the next one's.
  clearAnilistCache();
  const calls = [];
  const queries = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push(target);

    if (target.includes('graphql.anilist.co')) {
      const { query, variables = {} } = JSON.parse(init.body);
      queries.push(query);
      if (/Page\(/.test(query)) {
        return jsonResponse({ data: { Page: { media: Object.values(RAW).slice(0, 3).map((m) => ({
          id: m.id, format: m.format, episodes: m.episodes, seasonYear: m.seasonYear,
          status: m.status, averageScore: m.averageScore,
          startDate: m.startDate, title: m.title, coverImage: m.coverImage,
        })) } } });
      }
      const blocks = mediaBlocks(query);
      const idOf = (block) => (block.idParam === '$id' ? Number(variables.id) : Number(block.idParam));
      const aliased = blocks.filter((block) => block.alias);
      if (aliased.length) {
        const data = {};
        for (const block of aliased) data[block.alias] = project(RAW[idOf(block)] || null, block.selection);
        // AniList nulls the *whole* selection when one alias misses, and says
        // so with errors[]. A client that throws on that discards good data.
        if (Object.values(data).some((value) => value == null)) {
          const errors = [{ message: 'Not Found.', status: 404 }];
          return new Response(JSON.stringify({ data, errors }), { status: 404, headers: { 'content-type': 'application/json' } });
        }
        return jsonResponse({ data });
      }
      const only = blocks[0];
      if (!only) return jsonResponse({ data: {} });
      return jsonResponse({ data: { Media: project(RAW[idOf(only)] || null, only.selection) } });
    }

    if (target.includes('/api/series?slug=')) {
      return jsonResponse({ success: true, data: series || { seriesTitle: 'Naruto', year: '2002', stats: { episodesCount: 220 } } });
    }

    if (target.includes('/stream/series/anilist:') || target.includes('/stream/movie/anilist:')) {
      if (!aio) return new Response('{}', { status: 404 });
      return jsonResponse(aio);
    }

    throw new Error(`unstubbed fetch: ${target}`);
  };
  return { calls, queries, restore: () => { globalThis.fetch = real; } };
}

test('GET /api/anime?anilist= builds a TMDB-shaped tree', async () => {
  const net = stubNetwork();
  try {
    const { default: handler } = await import('../api/anime.js');
    const res = await handler(new Request('https://api.example/api/anime?anilist=1735'));
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.data.id, 'anilist:1735');
    assert.equal(body.data.title, 'Naruto: Shippuden');
    assert.equal(body.data.seasonCount, 3);
    assert.equal(body.data.currentSeason, 2);
    assert.deepEqual(body.data.seasons.map((s) => s.anilistId), [20, 1735, 34566]);
    assert.deepEqual(body.data.seasons.map((s) => s.streamBase), ['anilist:20', 'anilist:1735', 'anilist:34566']);
    assert.equal(body.data.seasons[0].episodeList.length, 220);
    assert.equal(body.data.seasons[0].episodeList[0].streamId, 'anilist:20:1');
    assert.equal(body.data.specials.length, 1);
    assert.equal(body.data.specials[0].format, 'MOVIE');
    assert.equal(body.data.rating, '8.4');
    assert.equal(body.data.studios[0], 'Pierrot');
    assert.match(body.data.description, /^A ninja & his dream\./);
    assert.equal(body.stats.totalEpisodes, 1013);
  } finally {
    net.restore();
  }
});

test('GET /api/anime?slug= resolves the Tooniboy title first', async () => {
  const net = stubNetwork();
  try {
    const { default: handler } = await import('../api/anime.js');
    const body = await (await handler(new Request('https://api.example/api/anime?slug=naruto'))).json();
    assert.equal(body.data.matched.title, 'Naruto');
    assert.equal(body.data.matched.anilistId, 20);
    assert.ok(net.calls.some((c) => c.includes('/api/series?slug=naruto')));
  } finally {
    net.restore();
  }
});

test('a title AniList does not know is a 404, not a guess', async () => {
  const net = stubNetwork();
  try {
    const { default: handler } = await import('../api/anime.js');
    const res = await handler(new Request('https://api.example/api/anime?title=Some Show That Does Not Exist'));
    assert.equal(res.status, 404);
    assert.match((await res.json()).error, /no confident match/i);
  } finally {
    net.restore();
  }
});

test('asking for streams without an AIOStreams configuration says so', async () => {
  const net = stubNetwork();
  const saved = process.env.AIOSTREAMS_CONFIG;
  delete process.env.AIOSTREAMS_CONFIG;
  try {
    const { default: handler } = await import('../api/anime.js');
    const res = await handler(new Request('https://api.example/api/anime?anilist=20&episode=1'));
    const body = await res.json();
    assert.equal(res.status, 400);
    assert.match(body.hint, /AIOSTREAMS_CONFIG/);
    assert.equal(body.streamId, 'anilist:20:1');
  } finally {
    if (saved !== undefined) process.env.AIOSTREAMS_CONFIG = saved;
    net.restore();
  }
});

test('streams come back normalised, Hindi first, playable before torrents', async () => {
  process.env.AIOSTREAMS_CONFIG = 'cfg-test';
  const net = stubNetwork({
    aio: {
      streams: [
        { name: '[TB] 1080p', description: 'Naruto 1x1 1080p', infoHash: 'deadbeef' },
        { name: '[TB+] 720p', description: 'Naruto 1x1 720p English', url: 'https://cdn.example/n/1/720.m3u8' },
        { name: '[TB+] 1080p', description: 'Naruto 1x1 1080p Hindi', url: 'https://cdn.example/n/1/1080.m3u8' },
      ],
    },
  });
  try {
    const { default: handler } = await import('../api/anime.js');
    const res = await handler(new Request('https://api.example/api/anime?anilist=20&episode=1'));
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.data.streamId, 'anilist:20:1');
    assert.equal(body.data.needsDebrid, false);
    assert.equal(body.stats.hindi, 1);
    assert.equal(body.stats.torrents, 1);

    const [first] = body.data.servers;
    assert.equal(first.language, 'Hindi');
    assert.equal(first.playback, 'stream');
    assert.ok(first.streamUrl.startsWith('https://api.example/api/stream?url='));
    assert.equal(body.data.servers.at(-1).status, 'torrent');
    assert.ok(net.calls.some((c) => c.includes('/stream/series/anilist:20:1.json')));
    assert.equal(process.env.AIOSTREAMS_CONFIG, 'cfg-test');
  } finally {
    delete process.env.AIOSTREAMS_CONFIG;
    net.restore();
  }
});

test('the browse grid is AniList trendings or a search, as cards', async () => {
  const net = stubNetwork();
  try {
    const { default: handler } = await import('../api/anime.js');

    const popular = await (await handler(new Request('https://api.example/api/anime?popular=1'))).json();
    assert.equal(popular.data.mode, 'popular');
    assert.equal(popular.data.query, null);
    assert.equal(popular.data.items.length, 3);
    const card = popular.data.items[0];
    assert.equal(card.href, `#/anime?anilist=${card.anilistId}`);
    assert.equal(card.id, `anilist:${card.anilistId}`);
    assert.ok(card.title && card.image, 'a card without art is a blank tile');
    assert.equal(card.rating, '8.4');

    const searched = await (await handler(new Request('https://api.example/api/anime?search=naruto'))).json();
    assert.equal(searched.data.mode, 'search');
    assert.equal(searched.data.query, 'naruto');
    assert.equal(searched.stats.count, searched.data.items.length);
  } finally {
    net.restore();
  }
});


test('AniList queries stay inside the ceilings production enforces', async () => {
  const net = stubNetwork();
  try {
    const { default: handler } = await import('../api/anime.js');
    const res = await handler(new Request('https://api.example/api/anime?anilist=1735'));
    assert.equal(res.status, 200);

    assert.ok(net.queries.length > 1, 'the graph is several small queries, not one big one');
    for (const query of net.queries) {
      assert.ok(query.length < 2000, `query is ${query.length} chars — AniList rejects large ones`);
      // `relations` is a 25-node connection and streamingEpisodes is a list:
      // asking for both in one selection is what blew the 500-complexity budget.
      const both = /relations\s*\{/.test(query) && /streamingEpisodes/.test(query);
      assert.equal(both, false, 'a query never mixes the two expensive selections');
      // The full field list may accompany relations only when it is the single
      // Media in the query; batched, it is what blew the 500 ceiling.
      const blocks = (query.match(/Media\s*\(/g) || []).length;
      if (/description\(asHtml/.test(query) && blocks > 1) {
        assert.equal(blocks, 1, 'the heavy field list is never batched');
      }
      const aliases = (query.match(/Media\s*\(/g) || []).length;
      assert.ok(aliases <= 8, `batched at ${aliases} Media blocks, expected <= 8`);
    }
  } finally {
    net.restore();
  }
});


test('one unknown id in a batch does not poison the rest', async () => {
  const net = stubNetwork();
  try {
    const { default: handler } = await import('../api/anime.js');
    const res = await handler(new Request('https://api.example/api/anime?anilist=1735'));
    const body = await res.json();
    assert.equal(res.status, 200, 'the batch had a null alias; the answer is still the answer');
    // The manga adaptation is a relation edge, and it is not a season.
    assert.deepEqual(body.data.seasons.map((s) => s.anilistId), [20, 1735, 34566]);
    assert.equal(body.data.specialCount, 1, 'manga edges never become specials');
    assert.ok(net.queries.some((q) => /Media\(id: \d+\)/.test(q) && !/type: ANIME/.test(q)),
      'hops ask for the id alone, so a manga id cannot 404 the batch');
  } finally {
    net.restore();
  }
});


test('a rate limit mid-walk costs seasons, not the page', async () => {
  const net = stubNetwork();
  const realFetch = globalThis.fetch;
  let anilistCalls = 0;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('graphql.anilist.co')) {
      anilistCalls += 1;
      // The root answers; every enrichment after it is throttled.
      if (anilistCalls > 1) return new Response('{"errors":[{"message":"Too Many Requests"}]}', { status: 429 });
    }
    return realFetch(url, init);
  };
  try {
    const { default: handler } = await import('../api/anime.js');
    const res = await handler(new Request('https://api.example/api/anime?anilist=1735'));
    const body = await res.json();
    assert.equal(res.status, 200, 'the show it did load is still the show you get');
    assert.equal(body.data.title, 'Naruto: Shippuden');
    assert.equal(body.data.seasonCount, 1, 'neighbours were throttled away, the root remains');
    assert.equal(body.data.currentSeason, 1);
  } finally {
    globalThis.fetch = realFetch;
    net.restore();
  }
});


test('a container the browser cannot open is a download, not a player', () => {
  const payload = {
    streams: [
      { name: 'RD · 1080p', url: 'https://rd.example/file/Naruto.S01E01.1080p.mkv?token=x' },
      { name: 'RD · 720p', url: 'https://rd.example/file/Naruto.S01E01.720p.mp4' },
      { name: 'RD · HLS', url: 'https://rd.example/playlist/master.m3u8' },
    ],
  };
  const { servers, stats } = normalizeStreams(payload, { origin: 'https://api.example' });
  const byQuality = Object.fromEntries(servers.map((s) => [s.quality || 'none', s]));

  assert.equal(byQuality['1080p']?.playback, 'download', 'an .mkv is a file, not a stream');
  assert.equal(byQuality['1080p']?.status, 'download');
  assert.match(byQuality['1080p']?.note || '', /MKV/);
  assert.equal(byQuality['1080p']?.streamUrl, null, 'nothing to proxy: the browser cannot decode it');
  assert.equal(byQuality['720p']?.playback, 'stream', 'an .mp4 is still playable');
  assert.equal(byQuality['none']?.playback, 'stream', 'and so is HLS');
  assert.equal(stats.downloads, 1);
  assert.equal(stats.playable ?? servers.filter((s) => s.playback === 'stream').length, 2);
});
