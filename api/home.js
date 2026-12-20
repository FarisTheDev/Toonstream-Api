// api/home.js
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import {
  absolutizeUrl,
  normalizeImage,
  scrapePostList,
  scrapeNamedMediaList,
  extractLinks,
  extractScheduleObj,
  json,
  guardMethod,
} from '../lib/helper.js';

/* ── Featured shows (logo strip) ─────────────────────────────────── */
function scrapeFeaturedShows(html) {
  const featured = [];
  const wrapperRe = /<div\b[^>]*class=["'][^"']*gs_logo_single--wrapper[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
  for (const match of html.matchAll(wrapperRe)) {
    const block = match[1];
    const imageTag = block.match(/<img\b[^>]*>/i)?.[0] ?? '';
    const imageAttrs = Object.fromEntries(
      [...imageTag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
        .map(item => [item[1].toLowerCase(), item[2] ?? item[3] ?? ''])
    );
    const link = [...block.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi)][0]?.[1] ?? '';
    const title = imageAttrs.title || imageAttrs.alt || '';
    if (title || link) {
      featured.push({
        title,
        image: normalizeImage(imageAttrs['data-src'] || imageAttrs.src || ''),
        searchUrl: link,
        srcset: imageAttrs.srcset || null,
      });
    }
  }
  return featured;
}

/* ── Latest episodes ─────────────────────────────────────────────── */
function scrapeLatestEpisodes(html) {
  const cards = scrapeNamedMediaList(html, /latest\s+episodes?/i);
  return cards.map(card => {
    const episodeSource = `${card.imageAlt} ${card.title}`;
    const episodeMatch = episodeSource.match(/(?:^|\s)(\d{1,2})\s*x\s*(\d{1,3})\b/i) ||
      episodeSource.match(/\bS(?:eason)?\s*(\d+)\s*[|·,:-]?\s*E(?:pisode)?\s*(\d+)\b/i);
    const full = episodeMatch ? `${episodeMatch[1]}x${episodeMatch[2]}` : '';
    const titleSource = /^(?:S(?:eason)?\s*\d+|E(?:pisode)?\s*\d+)/i.test(card.title)
      ? card.imageAlt
      : (card.title || card.imageAlt);
    const title = titleSource.replace(/\s*\d{1,2}\s*x\s*\d{1,3}\s*$/i, '').trim() || titleSource;
    return {
      title: title || card.title,
      episodeNumber: episodeMatch
        ? { season: Number(episodeMatch[1]), episode: Number(episodeMatch[2]), full }
        : { full: '' },
      image: card.image,
      imageAlt: card.imageAlt,
      url: card.url,
      timeAgo: '',
    };
  });
}

/* ── Weekly schedule ──────────────────────────────────────────────── */
function scrapeSchedule(html) {
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const schedule = Object.fromEntries(days.map(day => [day, []]));

  // Current theme: the widget hydrates from an inline `scheduleObj` JSON
  // literal — the DOM itself never contains the entries.
  const fromScript = extractScheduleObj(html);
  if (fromScript) {
    for (const day of days) {
      const items = Array.isArray(fromScript[day]) ? fromScript[day] : [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const time = String(item.time ?? '').trim();
        const show = String(item.title ?? item.show ?? '').trim();
        if (!time && !show) continue;
        schedule[day].push({ time, show, note: String(item.note ?? '').trim() });
      }
    }
    return schedule;
  }

  // Legacy widget markup (older deployments kept entries in tab panes).
  const paneRe = /<(?:div|section)\b(?=[^>]*\bclass=["'][^"']*custom-tab-pane)[^>]*\bid=["'](\w+)["'][^>]*>([\s\S]*?)(?=<(?:div|section)\b[^>]*class=["'][^"']*custom-tab-pane|<\/div>\s*<\/div>)/gi;
  for (const match of html.matchAll(paneRe)) {
    const day = match[1].toLowerCase();
    if (!days.includes(day)) continue;
    const itemRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
    for (const item of match[2].matchAll(itemRe)) {
      const time = item[1].match(/class=["'][^"']*schedule-time[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1];
      const show = item[1].match(/class=["'][^"']*schedule-description[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1];
      if (time && show) schedule[day].push({ time: time.replace(/<[^>]+>/g, '').trim(), show: show.replace(/<[^>]+>/g, '').trim() });
    }
  }
  return schedule;
}

/* ── Alphabet nav ─────────────────────────────────────────────────── */
function scrapeAlphabetNav(html) {
  const links = extractLinks(html);
  return links.flatMap(link => {
    const match = link.href.match(/\/letter\/([^/?#]+)\/?(?:[?#]|$)/i);
    if (!match) return [];
    const token = decodeURIComponent(match[1]);
    return [{
      letter: token === '0-9' ? '#' : (link.title || token).trim(),
      url: link.href,
      active: /(?:^|\s)(?:on|active)(?:\s|$)/i.test(link.className),
    }];
  }).filter((item, index, all) => all.findIndex(candidate => candidate.url === item.url) === index);
}

/* ── Handler ──────────────────────────────────────────────────────── */
export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const { html, baseUrl } = await fetchPage('/home');
    const namedSeries = scrapeNamedMediaList(html, /latest\s+series/i);
    const namedMovies = scrapeNamedMediaList(html, /latest\s+movies/i);
    const data = {
      baseUrl,
      scrapedAt: new Date().toISOString(),
      // Featured images/links arrive site-relative — hand consumers absolute
      // URLs like every other media field.
      featured: scrapeFeaturedShows(html).map(item => ({
        ...item,
        image: absolutizeUrl(item.image, baseUrl) || item.image,
        searchUrl: absolutizeUrl(item.searchUrl, baseUrl) || item.searchUrl,
      })),
      latestEpisodes: scrapeLatestEpisodes(html),
      latestSeries: namedSeries.length ? namedSeries : scrapePostList(html, 'widget_list_movies_series-2'),
      latestMovies: namedMovies.length ? namedMovies : scrapePostList(html, 'widget_list_movies_series-3'),
      schedule: scrapeSchedule(html),
      alphabetNav: scrapeAlphabetNav(html),
    };

    return json({
      success: true,
      data,
      stats: {
        featuredCount: data.featured.length,
        latestEpisodesCount: data.latestEpisodes.length,
        latestSeriesCount: data.latestSeries.length,
        latestMoviesCount: data.latestMovies.length,
        scheduleCount: Object.values(data.schedule).filter(items => items.length > 0).length,
        scheduleItemsCount: Object.values(data.schedule).reduce((total, items) => total + items.length, 0),
        alphabetNavCount: data.alphabetNav.length,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
