// api/series.js
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import {
  decodeHtml,
  extractHtmlElements,
  extractLinks,
  extractTermLinks,
  normalizeImage,
  json,
  guardMethod,
} from '../lib/helper.js';

const clean   = (s) => s?.replace(/\s+/g, ' ').trim() ?? null;
const fixImg  = (src) => normalizeImage(src?.startsWith('//') ? 'https:' + src : src);
const first   = (html, re) => clean(html.match(re)?.[1]);
const allText = (html, re) => {
  const m = html.match(re);
  if (!m) return [];
  return [...m[1].matchAll(/>([^<]+)</g)].map(x => clean(x[1])).filter(Boolean);
};

function parseSeries(html, slug) {
  // Title: tolerant of attribute order and heading level — the live markup no
  // longer matches `<h1 class="entry-title">` literally.
  const headings = extractHtmlElements(html, ['h1', 'h2']);
  const titleEl = headings.find(node => /(?:^|\s)entry-title(?:\s|$)/i.test(node.attrs.class || ''))
    || headings.find(node => node.tag === 'h1' && node.text.trim());
  const docTitle = first(html, /<title[^>]*>([\s\S]*?)<\/title>/i)
    ?.replace(/\s*[|–—-]\s*(?:tooniboy|toonstream).*$/i, '')
    .trim();
  const title = clean(titleEl?.text) || docTitle || clean(slug.replace(/-/g, ' '));

  // Poster: first content image, skipping site chrome.
  const skipImg = /logo|slider|flag|language|avatar|social|emoji|banner|icon/i;
  const images = extractHtmlElements(html, 'img')
    .map(node => ({
      src: node.attrs['data-lazy-src'] || node.attrs['data-src'] || node.attrs['data-original'] || node.attrs.src || '',
      marks: `${node.attrs.class || ''} ${node.attrs.alt || ''}`,
    }))
    .filter(item => item.src && !/^data:/i.test(item.src));
  const poster = images.find(item => !skipImg.test(item.src) && !skipImg.test(item.marks)) || images[0];
  const image = fixImg(poster?.src);

  // Rating scoped to the page's own vote badge (first match wins).
  const voteEl = extractHtmlElements(html, ['span', 'div'])
    .find(node => /(?:^|\s)(?:vote|rating|score)(?:\s|$)/i.test(`${node.attrs.class || ''} ${node.attrs.id || ''}`));
  const voteText = voteEl?.text || '';
  const rating = voteText.match(/(?:TMDB|IMDb)\s*([\d.]+)/i)?.[1]
    || voteText.match(/([\d.]+)\s*(?:TMDB|IMDb)/i)?.[1]
    || '';

  const year = first(html, /class="year[^"]*">(\d{4})/)
    || extractHtmlElements(html, ['span', 'div'])
      .find(node => /(?:^|\s)year(?:\s|$)/i.test(node.attrs.class || ''))
      ?.text.match(/\b(\d{4})\b/)?.[1]
    || null;

  // Counts like "18 Seasons" — any wrapping tag/attr order, then plain text.
  const countOf = (label) => {
    const tagged = html.match(new RegExp(`<([a-z][\\w:-]*)[^>]*>\\s*(\\d+)\\s*</\\1>\\s*${label}`, 'i'));
    const plain = html.replace(/<[^>]+>/g, ' ').match(new RegExp(`(\\d+)\\s+${label}\\b`, 'i'));
    return Number(tagged?.[2] ?? plain?.[1] ?? 0);
  };

  const namesOf = (links, fallback) => {
    const names = links.map(link => link.name);
    return names.length ? names : fallback.filter(value => value && !/^[\s,·|.&-]+$/.test(value));
  };

  return {
    seriesSlug:    slug,
    title,
    image,
    rating,
    year:          year ?? null,
    totalSeasons:  countOf('Seasons?'),
    totalEpisodes: countOf('Episodes?'),
    categories:    namesOf(extractTermLinks(html, 'categories'), allText(html, /class="genres">([\s\S]*?)<\/span>/)),
    tags:          namesOf(extractTermLinks(html, 'tags'), allText(html, /class="tag fa-tag">([\s\S]*?)<\/span>/)),
    cast:          namesOf(extractTermLinks(html, 'cast'), allText(html, /class="loadactor">([\s\S]*?)<\/p>/)),
    availableSeasons: [...new Set(
      [...html.matchAll(/data-season="(\d+)"/g)].map(m => Number(m[1]))
    )].sort((a, b) => a - b).map(n => ({ seasonNumber: n, name: `Season ${n}` })),
  };
}

/* ── Episode extraction ────────────────────────────────────────────
 *
 * The old parser split the page on the exact literal
 * `<article class="post dfx fcl episodes` — any class reordering dropped
 * every episode, and season numbers came only from a strict `AxB` label,
 * so "Episode N"-style rows landed in the wrong (or no) season. The
 * parser below takes every element that links to an episode and infers
 * season/episode from several independent signals.
 */

const NUM_EPI_RE  = /<span[^>]*class="[^"]*\bnum-epi\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i;
const HEADING_RE  = /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i;
const TITLE_RE    = /<h[1-6][^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]*?)<\/h[1-6]>/i;
const IMG_SRC_RE  = /<img[^>]*?(?:data-lazy-src|data-src|data-original|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const TIME_RE     = /class="[^"]*\btime\b[^"]*"[^>]*>([\s\S]*?)<\/(?:span|time)>/i;

/** "4x2", "S4 E2", "S4E2", "Season 4 Episode 2" → { season, episode } */
function seasonEpisodeFromLabel(text) {
  const source = String(text ?? '');
  const m =
    source.match(/\bS(?:eason)?\s*(\d{1,2})\s*[|·,:.\-–—]?\s*E(?:p(?:isode)?)?\s*#?\s*(\d{1,3})\b/i) ||
    source.match(/\b(\d{1,2})\s*[x×]\s*(\d{1,3})\b/);
  return m ? { season: Number(m[1]), episode: Number(m[2]) } : null;
}

/** "EP 3", "Episode 3", bare "3" → 3 */
function episodeOnlyFromLabel(text) {
  const source = String(text ?? '');
  const m = source.match(/\b(?:EP?|Episode)\s*\.?\s*#?\s*(\d{1,3})\b/i)
    ?? source.match(/^\s*#?\s*(\d{1,3})\s*$/);
  return m ? Number(m[1]) : null;
}

/** "-2x5", "s2e5", "season-2-episode-5" in an episode URL → { season, episode } */
function seasonEpisodeFromUrl(url) {
  const source = String(url ?? '');
  const m =
    source.match(/(\d{1,2})\s*[x×]\s*(\d{1,3})(?:[/?#]|$)/i) ||
    source.match(/s(?:eason)?[-_.]?(\d{1,2})[-_.]?e(?:p(?:isode)?)?[-_.]?(\d{1,3})(?:[/?#]|$)/i) ||
    source.match(/season[-_.](\d{1,2})[-_.]episode[-_.](\d{1,3})/i);
  return m ? { season: Number(m[1]), episode: Number(m[2]) } : null;
}

/**
 * Season containers in document order: `<div id="seasons-2">`, `<ul
 * data-season="2">`, … Tab anchors are deliberately excluded — a row belongs
 * to the last container that opened before it.
 */
function seasonContainerHints(html) {
  const hints = [];
  for (const match of html.matchAll(/<(?:div|section|ul)\b[^>]*>/gi)) {
    const tag = match[0];
    const seasonAttr = tag.match(/\bdata-season\s*=\s*"?(\d+)"?/i)?.[1];
    const idMatch    = tag.match(/\bid\s*=\s*["'][^"']*seasons?[-_]?(\d+)[^"']*["']/i)?.[1];
    const season = Number(seasonAttr || idMatch);
    if (Number.isInteger(season) && season >= 1) hints.push({ season, start: match.index });
  }
  return hints;
}

function seasonAt(hints, position) {
  let found = null;
  for (const hint of hints) {
    if (hint.start >= position) break;
    found = hint.season;
  }
  return found;
}

const NAV_TITLE_RE = /^(?:prev|previous|next|back)(?:\s+(?:episode|page))?[\s.:»«–—-]*$/i;

function parseEpisodes(html, slug = '') {
  const hints = seasonContainerHints(html);
  const best = new Map(); // episode URL -> best parsed entry

  for (const record of extractHtmlElements(html, ['li', 'article', 'div'])) {
    const links = extractLinks(record.html).filter(link => /\/episode\//i.test(link.href));
    if (!links.length) continue;

    const label   = (record.html.match(NUM_EPI_RE)?.[1] ?? '').replace(/<[^>]*>/g, '').trim();
    const heading = (record.html.match(TITLE_RE)?.[1] ?? record.html.match(HEADING_RE)?.[1] ?? '')
      .replace(/<[^>]*>/g, '').trim();
    const imgRaw = record.html.match(IMG_SRC_RE);
    const image  = fixImg(imgRaw?.[1] ?? imgRaw?.[2] ?? '') || '';
    const time   = (record.html.match(TIME_RE)?.[1] ?? '').replace(/<[^>]*>/g, '').trim();

    // Prefer the row-level element: one that carries the episode label and
    // poster beats both its inner fragments and its outer wrapper. Wrappers
    // holding several episode links are penalised — their first label/image
    // belongs to some other episode.
    const distinctUrls = new Set(links.map(link => link.href));
    const score = (label ? 3 : 0) + (image ? 3 : 0) + (heading ? 1 : 0) - 4 * (distinctUrls.size - 1);
    const size  = record.html.length;

    for (const link of links) {
      const url = decodeHtml(String(link.href).trim());
      if (!url || NAV_TITLE_RE.test(link.title || '')) continue;

      const prior = best.get(url);
      if (prior && (prior.score > score || (prior.score === score && prior.size <= size))) continue;

      const explicit = seasonEpisodeFromLabel(`${label} ${heading}`) || seasonEpisodeFromUrl(url);
      const containerSeason = Number(record.attrs?.['data-season']) || seasonAt(hints, record.start);
      const episodeOnly = explicit ? null : (episodeOnlyFromLabel(label) ?? episodeOnlyFromLabel(heading));

      let seasonNumber;
      let episodeNumber;
      if (explicit) {
        seasonNumber  = explicit.season;
        episodeNumber = `${explicit.season}x${explicit.episode}`;
      } else {
        // Season stays null when nothing on the card says which season it
        // belongs to — the handler fills it from the season-page context.
        seasonNumber  = containerSeason || null;
        episodeNumber = episodeOnly != null ? String(episodeOnly) : (label || '');
      }

      const entryTitle = (record.html.match(TITLE_RE)?.[1] ?? '').replace(/<[^>]*>/g, '').trim();
      const linkTitle  = (link.title || '').replace(/<[^>]*>/g, '').trim();
      const title = clean(entryTitle || heading || linkTitle)
        || (episodeOnly != null ? `Episode ${episodeOnly}` : clean(slug.replace(/-\d{1,2}x\d{1,3}$/i, '').replace(/-/g, ' ')))
        || '';

      best.set(url, {
        score,
        size,
        entry: {
          seasonNumber,
          episodeNumber,
          title,
          image,
          time,
          url,
          servers: [{ serverNumber: 0, displayNumber: 1, name: 'X', src: null }],
        },
      });
    }
  }

  return [...best.values()]
    .map(item => item.entry)
    .sort((a, b) =>
      (a.seasonNumber - b.seasonNumber) ||
      (episodeSortKey(a) - episodeSortKey(b)) ||
      String(a.url).localeCompare(String(b.url))
    );
}

function episodeSortKey(episode) {
  const match = String(episode.episodeNumber ?? '').match(/(\d+)\s*[x×]\s*(\d+)/);
  return match ? Number(match[1]) * 1000 + Number(match[2]) : Number.MAX_SAFE_INTEGER;
}

/**
 * Season tab links with real hrefs ("Season 3" → /series/foo/season/3/).
 * Used to fetch seasons that lazy-load their episodes from their own page.
 */
function scrapeSeasonLinks(html, slug = '') {
  const out = [];
  const seen = new Set();
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = match[1];
    const href  = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)?.slice(1).find(Boolean) ?? '';
    if (!href || /^\s*#|javascript:/i.test(href) || /\/episode\//i.test(href)) continue;

    const text = match[2].replace(/<[^>]*>/g, '').trim();
    const dataSeason = attrs.match(/\bdata-season\s*=\s*"?(\d+)"?/i)?.[1];
    const labelSeason = text.match(/^season\s*(\d+)$/i)?.[1];
    const season = Number(dataSeason || labelSeason);
    if (!Number.isInteger(season) || season < 1) continue;
    if (!dataSeason && !labelSeason) continue;

    const trimmed = href.replace(/\/+$/, '');
    if (slug && trimmed.endsWith(`/series/${slug}`)) continue; // the page we already have

    const key = `${season}|${href}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ seasonNumber: season, url: href });
  }
  return out;
}

function upstreamPath(url, baseUrl) {
  try {
    const target = new URL(url, `${baseUrl}/`);
    const base = new URL(baseUrl);
    if (target.origin !== base.origin) return null;
    return target.pathname + target.search;
  } catch {
    return null;
  }
}

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const slug = new URL(request.url).searchParams.get('slug');
    if (!slug) return json({ success: false, error: 'Parameter "slug" is required.' }, 400);

    const { html, baseUrl } = await fetchPage(`/series/${slug}/`);

    const series      = parseSeries(html, slug);
    const episodesRaw = parseEpisodes(html, slug);

    // When a season has no inline episodes but the page links to its own
    // season page, fetch and merge it — one missing season must not make the
    // API look like the series has none.
    const seenUrls = new Set(episodesRaw.map(ep => ep.url));
    const covered  = new Set(episodesRaw.map(ep => ep.seasonNumber));
    let fetches = 0;
    for (const link of scrapeSeasonLinks(html, slug)) {
      if (covered.has(link.seasonNumber) || fetches >= 8) continue;
      const path = upstreamPath(link.url, baseUrl);
      if (!path) continue;
      try {
        const { html: seasonHtml } = await fetchPage(path);
        fetches += 1;
        for (const ep of parseEpisodes(seasonHtml, slug)) {
          if (seenUrls.has(ep.url)) continue;
          seenUrls.add(ep.url);
          if (!ep.seasonNumber) ep.seasonNumber = link.seasonNumber;
          episodesRaw.push(ep);
        }
        covered.add(link.seasonNumber);
      } catch {
        // Keep going — a single broken season page must not fail the series.
      }
    }

    // Finalize season/episode labels now that season context is known.
    for (const ep of episodesRaw) {
      if (ep.seasonNumber == null) ep.seasonNumber = 1;
      if (/^\d+$/.test(ep.episodeNumber)) ep.episodeNumber = `${ep.seasonNumber}x${ep.episodeNumber}`;
    }

    const seasonsMap = {};
    for (const ep of episodesRaw) {
      const n = ep.seasonNumber ?? 1;
      if (!seasonsMap[n]) {
        seasonsMap[n] = { seasonNumber: n, year: series.year, rating: series.rating, episodes: [] };
      }
      seasonsMap[n].episodes.push(ep);
    }
    // Every advertised season appears — even before its episodes are known.
    for (const season of series.availableSeasons) {
      if (!seasonsMap[season.seasonNumber]) {
        seasonsMap[season.seasonNumber] = {
          seasonNumber: season.seasonNumber,
          year: series.year,
          rating: series.rating,
          episodes: [],
        };
      }
    }
    for (const season of Object.values(seasonsMap)) {
      season.episodes.sort((a, b) => episodeSortKey(a) - episodeSortKey(b));
    }
    const seasons = Object.values(seasonsMap).sort((a, b) => a.seasonNumber - b.seasonNumber);

    return json({
      success: true,
      data: {
        ...series,
        requestedSeasons: seasons.map(s => s.seasonNumber),
        seasons,
      },
      stats: {
        totalSeasons:         series.totalSeasons,
        requestedSeasons:     seasons.length,
        fetchedEpisodes:      episodesRaw.length,
        includesServerSources: true,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}

export { parseSeries, parseEpisodes, scrapeSeasonLinks };
