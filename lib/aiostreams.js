/**
 * lib/aiostreams.js — turn an AIOStreams (Stremio addon) answer into the
 * `servers[]` shape the rest of this API and site already understand.
 *
 * Two facts drive the code:
 *  - an `anilist:<id>` stream id takes an *episode* only (no season), which is
 *    why one AniList entry == one season in this API; and
 *  - without a debrid account most addons answer with `infoHash` torrents,
 *    which no browser page can play. Those are reported honestly as
 *    `status: 'torrent'` instead of being dressed up as players.
 */

/* What a browser can actually play. MKV used to be on this list, which was a
 * lie: Chrome, Firefox and Edge have no Matroska demuxer, so a debrid link to
 * an .mkv opened a <video> that never produced a frame — indistinguishable in
 * the UI from a host refusing the connection. A file the browser cannot open is
 * a download, and says so. */
const PLAYABLE_STREAM = /\.(?:m3u8|mpd|mp4|webm)(?:$|[?#])/i;
const FILE_CONTAINER = /\.(?:mkv|avi|wmv|flv|m2ts|vob|iso)(?:$|[?#])/i;

const containerOf = (url) => (/\.([a-z0-9]{2,5})(?:$|[?#])/i.exec(String(url || ''))?.[1] || '').toUpperCase();

const HINDI = /\b(?:hindi|hin)\b/i;
const LANGUAGES = [
  [/english|\beng\b/i, 'English'],
  [/tamil|\btam\b/i, 'Tamil'],
  [/telugu|\btel\b/i, 'Telugu'],
  [/japanese|\bjpn?\b/i, 'Japanese'],
  [/multi/i, 'Multi-audio'],
];

/** `https://host/path` for a stream URL, tolerating the odd protocol-relative. */
export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') || ''; } catch { return ''; }
}

export function qualityOf(text = '') {
  const match = String(text).match(/\b(2160p|1440p|1080p|720p|576p|480p|360p|4k|8k)\b/i);
  if (!match) return null;
  const raw = match[1].toLowerCase();
  if (raw === '4k') return '2160p';
  if (raw === '8k') return '4320p';
  return raw;
}

/** Language labels a stream advertises — Hindi is the reason this exists. */
export function languagesOf(text = '') {
  const found = [];
  if (HINDI.test(text)) found.push('Hindi');
  for (const [re, label] of LANGUAGES) if (re.test(text) && !found.includes(label)) found.push(label);
  return found;
}

const QUALITY_RANK = { '4320p': 6, '2160p': 5, '1440p': 4, '1080p': 3, '720p': 2, '576p': 1, '480p': 1, '360p': 0 };

/**
 * Pure. `payload` is whatever the addon answered; `origin` is this API's own
 * origin so the CORS-safe `/api/stream` proxy can be built absolute.
 */
export function normalizeStreams(payload, { origin = '', instance = '' } = {}) {
  const streams = Array.isArray(payload?.streams) ? payload.streams : [];

  const servers = streams.map((stream, index) => {
    const label = String(stream?.name || stream?.description || '').trim();
    const filename = String(stream?.behaviorHints?.filename || '');
    // Addons put the useful part in different places: a short `name`, a rich
    // `description`, and sometimes only the filename.
    const text = `${label} ${filename} ${stream?.title || ''} ${stream?.description || ''}`;
    const quality = qualityOf(text) || qualityOf(filename);
    const languages = languagesOf(text);
    const url = typeof stream?.url === 'string' ? stream.url : '';
    const external = typeof stream?.externalUrl === 'string' ? stream.externalUrl : '';
    const infoHash = typeof stream?.infoHash === 'string' ? stream.infoHash : '';

    const base = {
      serverNumber: index + 1,
      displayNumber: index + 1,
      name: label.split('\n')[0].slice(0, 80) || (url ? hostOf(url) : `Stream ${index + 1}`),
      originalSrc: url || external || (infoHash ? `magnet:?xt=urn:btih:${infoHash}` : ''),
      src: '',
      streamUrl: null,
      status: 'no-media',
      playback: null,
      quality,
      language: languages[0] || null,
      languages,
      provider: /aiostreams/i.test(label) ? 'AIOStreams' : (hostOf(url) || 'AIOStreams'),
      instance: instance || null,
      source: 'aiostreams',
    };

    if (url && PLAYABLE_STREAM.test(url)) {
      return {
        ...base,
        src: url,
        status: 'resolved',
        playback: 'stream',
        // Raw stream hosts rarely send CORS headers: /api/stream re-serves them.
        streamUrl: origin ? `${origin}/api/stream?url=${encodeURIComponent(url)}` : null,
      };
    }
    if (url && FILE_CONTAINER.test(url)) {
      const ext = containerOf(url);
      return {
        ...base,
        src: url,
        status: 'download',
        playback: 'download',
        note: `${ext || 'This file'} is a container a browser cannot play — the link downloads it.`,
      };
    }
    if (url) {
      return { ...base, src: url, status: 'no-media', playback: 'iframe' };
    }
    if (external) {
      return { ...base, src: external, status: 'no-media', playback: 'iframe' };
    }
    if (infoHash) {
      return { ...base, status: 'torrent', playback: null };
    }
    return base;
  });

  // Playable first, Hindi ahead of the rest, then the best quality offered.
  const rank = (server) => {
    const kind = server.playback === 'stream' ? 0 : server.playback === 'iframe' ? 1 : 2;
    const hindi = server.languages?.includes('Hindi') ? 0 : 1;
    return [kind, hindi, -(QUALITY_RANK[server.quality] ?? -1)];
  };

  servers.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return 0;
  });

  return {
    servers: servers.map((server, index) => ({ ...server, displayNumber: index + 1 })),
    stats: {
      total: servers.length,
      playable: servers.filter((s) => s.playback === 'stream' || s.playback === 'iframe').length,
      hindi: servers.filter((s) => s.languages?.includes('Hindi')).length,
      torrents: servers.filter((s) => s.status === 'torrent').length,
      downloads: servers.filter((s) => s.playback === 'download').length,
    },
    needsDebrid: servers.length > 0 && servers.every((s) => s.status === 'torrent'),
  };
}

export const DEFAULT_INSTANCE = 'https://aiostreamsfortheweebsstable.midnightignite.me';

/**
 * `.../stremio/<config>/stream/series/anilist:123:4.json`
 *
 * `<config>` is not always one segment. Some instances issue a two-part path
 * (`<uuid>/<encrypted-blob>`), and the thing a person is most likely to have on
 * their clipboard is the whole manifest URL. Both are accepted here: each
 * segment is encoded separately so the slashes survive, and a full URL supplies
 * its own host (a config is only meaningful on the instance that minted it).
 */
export function streamUrlFor({ instance, config, anilistId, episode = null, type = 'series' }) {
  let base = String(instance || DEFAULT_INSTANCE).replace(/\/+$/, '');
  let path = String(config || '').trim();

  if (/^https?:\/\//i.test(path)) {
    try {
      const parsed = new URL(path);
      base = `${parsed.protocol}//${parsed.host}`;
      path = parsed.pathname;
    } catch {
      // Not a usable URL — let the segment cleaning below deal with it.
    }
  }

  path = path
    .replace(/^\/+|\/+$/g, '')
    .replace(/^stremio\//, '')
    .replace(/\/manifest\.json$/, '');

  const segments = path.split('/').filter(Boolean).map((segment) => encodeURIComponent(segment)).join('/');
  const id = type === 'movie' || episode == null
    ? `anilist:${Number(anilistId)}`
    : `anilist:${Number(anilistId)}:${Number(episode)}`;
  return `${base}/stremio/${segments}/stream/${type}/${id}.json`;
}

export async function fetchStreams({ instance, config, anilistId, episode = null, type = 'series', timeout = 25_000 }) {
  const url = streamUrlFor({ instance, config, anilistId, episode, type });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: 'application/json', 'user-agent': 'ToonsWorld/1.0 (+aiostreams client)' },
    });
    if (!res.ok) {
      throw Object.assign(new Error(`AIOStreams answered ${res.status}`), { status: res.status === 404 ? 404 : 502 });
    }
    return { url, payload: await res.json() };
  } finally {
    clearTimeout(timer);
  }
}
