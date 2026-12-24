/**
 * lib/anilist.js — the AniList spine behind TMDB-shaped seasons.
 *
 * AniList stores one entry per *season* (Naruto, Naruto Shippuden, Boruto are
 * three ids), while TMDB/Tooniboy show one series with a season list. So the
 * work here is a graph walk: follow PREQUEL/SEQUEL edges from whatever id the
 * visitor landed on, put the mainline entries in chronological order, number
 * them 1…N, and push everything else (movies, OVAs, recaps, spin-offs) into
 * `specials` where a season selector will not trip over them.
 *
 * Everything that decides *structure* is a pure function — the network only
 * supplies nodes. That keeps the interesting half testable with fixtures.
 */

const ENDPOINT = 'https://graphql.anilist.co';
const TIMEOUT_MS = 12_000;

/* Formats that are a season of the mainline story. Movies/OVAs/specials are
 * extras on TMDB and on Tooniboy, so they are not seasons here either. */
const SEASON_FORMATS = new Set(['TV', 'TV_SHORT', 'ONA']);
const SEASON_EDGES = new Set(['PREQUEL', 'SEQUEL']);

const MEDIA_FIELDS = `
  id
  type
  format
  status
  episodes
  duration
  season
  seasonYear
  averageScore
  popularity
  isAdult
  description(asHtml: false)
  genres
  title { romaji english native }
  coverImage { extraLarge large medium color }
  bannerImage
  startDate { year month day }
  studios(isMain: true) { nodes { name } }
  nextAiringEpisode { episode airingAt timeUntilAiring }
  streamingEpisodes { title thumbnail url site }
`;

const WITH_RELATIONS = `
  relations {
    edges {
      relationType(version: 2)
      node {
        id type format status episodes seasonYear
        title { romaji english native }
        coverImage { large }
        startDate { year month day }
      }
    }
  }
`;

/* --------------------------------- transport ------------------------------ */

let lastCall = 0;

/** AniList allows ~90 req/min; two calls back to back per request is fine, but
 *  a burst of visitors should not turn into a burst of 429s. */
async function throttle() {
  const wait = 1_200 - (Date.now() - lastCall);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastCall = Date.now();
}

export async function anilist(query, variables = {}) {
  await throttle();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: ctrl.signal,
    });
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after') || 60);
      throw Object.assign(new Error(`AniList rate limit — retry in ${retry}s`), { status: 429 });
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.errors?.length) {
      const message = body?.errors?.[0]?.message || `AniList answered ${res.status}`;
      throw Object.assign(new Error(message), { status: res.status >= 400 ? res.status : 502 });
    }
    return body.data;
  } finally {
    clearTimeout(timer);
  }
}

/* ----------------------------------- graph -------------------------------- */

const titleOf = (media) => media?.title?.english || media?.title?.romaji || media?.title?.native || '';

/** A node reduced to what the graph walk and the payload actually need. */
export function trimNode(media) {
  if (!media) return null;
  return {
    id: Number(media.id),
    type: media.type || 'ANIME',
    format: media.format || null,
    status: media.status || null,
    episodes: Number.isFinite(media.episodes) ? media.episodes : null,
    seasonYear: media.seasonYear || media.startDate?.year || null,
    startDate: media.startDate || null,
    title: media.title || {},
    coverImage: media.coverImage || {},
    bannerImage: media.bannerImage || null,
    description: media.description || null,
    averageScore: media.averageScore ?? null,
    genres: media.genres || [],
    studios: media.studios?.nodes?.map((n) => n.name) || [],
    nextAiringEpisode: media.nextAiringEpisode || null,
    streamingEpisodes: media.streamingEpisodes || [],
    relations: (media.relations?.edges || [])
      .map((edge) => ({
        relationType: String(edge.relationType || '').toUpperCase(),
        node: edge.node ? trimNode({ ...edge.node, relations: undefined }) : null,
      }))
      .filter((edge) => edge.node),
  };
}

/** Loads `rootId` plus enough of its relation graph to see the whole mainline. */
export async function loadGraph(rootId, { maxRounds = 3 } = {}) {
  const nodes = new Map();

  const rootData = await anilist(
    `query ($id: Int) { Media(id: $id, type: ANIME) { ${MEDIA_FIELDS} ${WITH_RELATIONS} } }`,
    { id: Number(rootId) },
  );
  const root = trimNode(rootData?.Media);
  if (!root) throw Object.assign(new Error(`No AniList anime with id ${rootId}`), { status: 404 });
  nodes.set(root.id, root);

  for (let round = 0; round < maxRounds; round++) {
    const missing = new Set();
    for (const node of nodes.values()) {
      for (const edge of node.relations) if (!nodes.has(edge.node.id)) missing.add(edge.node.id);
    }
    if (!missing.size) break;

    const ids = [...missing].slice(0, 50);
    const aliases = ids.map((id, i) => `m${i}: Media(id: ${id}, type: ANIME) { ${MEDIA_FIELDS} ${WITH_RELATIONS} }`);
    const data = await anilist(`query { ${aliases.join('\n')} }`);
    ids.forEach((id, i) => {
      const node = trimNode(data?.[`m${i}`]);
      if (node) nodes.set(node.id, node);
    });
  }

  return { nodes, rootId: root.id };
}

const dateKey = (node) => {
  const d = node.startDate || {};
  return [d.year || node.seasonYear || 9999, d.month || 12, d.day || 31]
    .map((n) => String(n).padStart(2, '0')).join('-');
};

const airedEpisodes = (node) => {
  if (node.nextAiringEpisode?.episode) return Math.max(0, node.nextAiringEpisode.episode - 1);
  return node.episodes ?? null;
};

const isSeason = (node) => SEASON_FORMATS.has(node?.format || '');

/**
 * Pure: turns loaded nodes into TMDB-shaped seasons + specials.
 *
 * Walks PREQUEL/SEQUEL transitively from the visited id, so landing on
 * Shippuden still shows Naruto as Season 1. Cycles and missing neighbours are
 * survivable — this runs on third-party data.
 */
export function buildSeasonGraph(nodes, rootId) {
  const byId = nodes instanceof Map ? nodes : new Map(Object.entries(nodes).map(([k, v]) => [Number(k), v]));
  const root = byId.get(Number(rootId));
  if (!root) return { seasons: [], specials: [], rootId: Number(rootId) };

  const mainline = new Map([[root.id, root]]);
  const extras = new Map();
  const seen = new Set();

  const walk = (startId) => {
    const queue = [startId];
    while (queue.length) {
      const id = queue.shift();
      if (seen.has(id)) continue;           // a cycle, or a node reached twice
      seen.add(id);
      const node = byId.get(id);
      if (!node) continue;

      for (const edge of node.relations) {
        const neighbour = byId.get(edge.node.id);
        if (!neighbour) continue;
        const linked = SEASON_EDGES.has(edge.relationType);
        if (linked && isSeason(neighbour)) {
          mainline.set(neighbour.id, neighbour);
          queue.push(neighbour.id);
        } else if (linked || edge.relationType === 'PARENT') {
          extras.set(neighbour.id, { node: neighbour, relationType: edge.relationType });
        } else {
          extras.set(neighbour.id, { node: neighbour, relationType: edge.relationType });
        }
      }
    }
  };

  walk(root.id);
  // A relation is often one-directional in AniList's data: reach back for
  // seasons that only link forward to us.
  for (const node of [...mainline.values()]) {
    for (const edge of node.relations) {
      const neighbour = byId.get(edge.node.id);
      if (!neighbour) continue;
      if (SEASON_EDGES.has(edge.relationType) && isSeason(neighbour)) {
        mainline.set(neighbour.id, neighbour);
        walk(neighbour.id);
      }
    }
  }

  const ordered = [...mainline.values()].sort((a, b) => dateKey(a).localeCompare(dateKey(b)) || a.id - b.id);

  const seasons = ordered.map((node, index) => ({
    number: index + 1,
    anilistId: node.id,
    title: titleOf(node),
    format: node.format,
    status: node.status,
    year: node.seasonYear,
    episodes: airedEpisodes(node),
    announcedEpisodes: node.episodes,
    airing: Boolean(node.nextAiringEpisode),
    image: node.coverImage?.large || node.coverImage?.extraLarge || null,
    isCurrent: node.id === root.id,
    episodeTitles: (node.streamingEpisodes || []).map((ep) => ep.title || null),
  }));

  const specials = [...extras.values()]
    .filter((entry) => !mainline.has(entry.node.id))
    .map(({ node, relationType }) => ({
      anilistId: node.id,
      title: titleOf(node),
      format: node.format,
      relationType,
      year: node.seasonYear,
      episodes: airedEpisodes(node),
      image: node.coverImage?.large || null,
    }))
    .sort((a, b) => (a.year || 0) - (b.year || 0) || a.anilistId - b.anilistId);

  return { seasons, specials, rootId: root.id };
}

/* ------------------------------ presentation ------------------------------ */

/** TMDB/Tooniboy-shaped series payload for one visited entry. */
export function normalizeAnime(root, graph) {
  const titles = {
    romaji: root.title?.romaji || null,
    english: root.title?.english || null,
    native: root.title?.native || null,
  };
  const display = titleOf(root);
  const seasons = graph.seasons.length
    ? graph.seasons
    : [{
      number: 1,
      anilistId: root.id,
      title: display,
      format: root.format,
      status: root.status,
      year: root.seasonYear,
      episodes: airedEpisodes(root),
      announcedEpisodes: root.episodes,
      airing: Boolean(root.nextAiringEpisode),
      image: root.coverImage?.large || null,
      isCurrent: true,
      episodeTitles: (root.streamingEpisodes || []).map((ep) => ep.title || null),
    }];

  const current = seasons.find((s) => s.isCurrent) || seasons[0];

  return {
    id: `anilist:${root.id}`,
    anilistId: root.id,
    pageType: 'anime',
    title: display,
    titles,
    aliases: [titles.romaji, titles.english, titles.native].filter(Boolean),
    description: root.description ? stripHtml(root.description) : null,
    image: root.coverImage?.extraLarge || root.coverImage?.large || null,
    banner: root.bannerImage || null,
    color: root.coverImage?.color || null,
    year: root.seasonYear || seasons[0]?.year || null,
    format: root.format,
    status: root.status,
    rating: root.averageScore != null ? (root.averageScore / 10).toFixed(1) : null,
    genres: root.genres,
    studios: root.studios,
    airing: Boolean(root.nextAiringEpisode),
    nextEpisode: root.nextAiringEpisode
      ? { episode: root.nextAiringEpisode.episode, airingAt: root.nextAiringEpisode.airingAt }
      : null,
    // The shape a season selector wants: one row per season, TMDB numbering.
    seasons: seasons.map(({ episodeTitles, ...rest }) => ({
      ...rest,
      episodeTitles: episodeTitles.filter(Boolean).slice(0, 50),
    })),
    seasonCount: seasons.length,
    specials: graph.specials,
    specialCount: graph.specials.length,
    currentSeason: current?.number ?? 1,
    episodes: episodesFor(current),
  };
}

/** Episodes of one season with the numbering a player needs (absolute within
 *  the AniList entry — exactly what an `anilist:<id>:<n>` stream id expects). */
export function episodesFor(season) {
  if (!season) return [];
  const total = season.episodes ?? season.announcedEpisodes ?? 0;
  const titles = season.episodeTitles || [];
  return Array.from({ length: Math.max(0, total) }, (_, i) => {
    const number = i + 1;
    return {
      number,
      title: titles[i] || (season.episodes ? `Episode ${number}` : `Episode ${number} (unaired)`),
      image: null,
      anilistId: season.anilistId,
      streamId: `anilist:${season.anilistId}:${number}`,
    };
  });
}

export function stripHtml(value = '') {
  return String(value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ------------------------------ title matching ---------------------------- */

export function normalizeTitle(value = '') {
  return String(value)
    .toLowerCase()
    .replace(/\b(?:season|part|cour|the final season|final season)\s*\d*\b/g, ' ')
    .replace(/\b(?:tv|ona|ova|special|movie|sub|dub|hindi|english|japanese)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const tokens = (value) => new Set(normalizeTitle(value).split(' ').filter(Boolean));

function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.max(a.size, b.size);
}

/**
 * Picks the AniList entry that belongs to the Tooniboy title the visitor is on.
 * Season suffixes are stripped first ("Naruto Shippuden Season 2" must not beat
 * "Naruto Shippuden" over "Naruto"), then the year and episode count break ties.
 */
export function pickBestMatch(candidates, { title = '', year = null, episodes = null } = {}) {
  const target = { tokens: tokens(title), norm: normalizeTitle(title) };
  if (!target.norm || !Array.isArray(candidates) || !candidates.length) return null;

  let best = null;
  for (const candidate of candidates) {
    const names = [candidate.title?.english, candidate.title?.romaji, candidate.title?.native].filter(Boolean);
    const scored = names.map((name) => {
      const norm = normalizeTitle(name);
      let score = 0;
      if (norm === target.norm) score += 100;
      else if (norm.startsWith(target.norm) || target.norm.startsWith(norm)) score += 70;
      score += Math.round(overlap(target.tokens, tokens(name)) * 50);
      return score;
    });
    const nameScore = Math.max(...scored, 0);

    let tie = 0;
    const candidateYear = candidate.seasonYear || candidate.startDate?.year || null;
    if (year && candidateYear) tie += Math.max(0, 10 - Math.abs(Number(year) - candidateYear) * 4);
    if (episodes && candidate.episodes) tie += Math.max(0, 8 - Math.abs(Number(episodes) - candidate.episodes) / 4);
    if (candidate.format === 'TV') tie += 2;

    const total = nameScore + tie;
    if (!best || total > best.total) best = { media: candidate, total, nameScore };
  }

  // A name that shares nothing with the query is a wrong answer, not a guess.
  return best && best.nameScore >= 50 ? best.media : null;
}

const CARD_FIELDS = `
  id format episodes seasonYear status averageScore
  title { romaji english native }
  coverImage { extraLarge large color }
  startDate { year }
`;

/** One grid card: the shape a browse/search grid needs and nothing more. */
export function animeCard(media) {
  if (!media?.id) return null;
  const title = titleOf(media);
  return {
    anilistId: Number(media.id),
    id: `anilist:${media.id}`,
    title,
    image: media.coverImage?.extraLarge || media.coverImage?.large || null,
    year: media.seasonYear || media.startDate?.year || null,
    format: media.format || null,
    status: media.status || null,
    episodes: Number.isFinite(media.episodes) ? media.episodes : null,
    rating: media.averageScore != null ? (media.averageScore / 10).toFixed(1) : null,
    href: `#/anime?anilist=${media.id}`,
  };
}

/** Grid feed: AniList's trending list, or a title search. */
export async function browseAnime({ search = '', page = 1, perPage = 24 } = {}) {
  const query = search
    ? `query ($search: String, $page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) { ${CARD_FIELDS} }
        }
      }`
    : `query ($page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(type: ANIME, sort: [TRENDING_DESC, POPULARITY_DESC]) { ${CARD_FIELDS} }
        }
      }`;
  const data = await anilist(query, search ? { search, page, perPage } : { page, perPage });
  return (data?.Page?.media || []).map(animeCard).filter(Boolean);
}

export async function searchAnime(search, perPage = 10) {
  const data = await anilist(
    `query ($search: String, $perPage: Int) {
      Page(perPage: $perPage) {
        media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
          id format episodes seasonYear startDate { year month day } title { romaji english native } coverImage { large }
        }
      }
    }`,
    { search, perPage },
  );
  return data?.Page?.media || [];
}

/** Tooniboy title → the AniList entry it is, or null. */
export async function resolveTitle({ title, year = null, episodes = null }) {
  const candidates = await searchAnime(title);
  const match = pickBestMatch(candidates, { title, year, episodes });
  return match ? { id: match.id, media: match, candidates } : null;
}
