// api/episode.js
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import {
  absolutizeUrl,
  decodeHtml,
  extractHtmlElements,
  extractLinks,
  normalizeImage,
  scrapeMediaList,
  json,
  guardMethod,
} from '../lib/helper.js';
import { resolveEmbed, streamProxyUrl } from '../lib/embed.js';

const LANGUAGES = [
  ['English', /\b(?:english|eng)\b/i],
  ['Hindi', /\bhindi\b/i],
  ['Japanese', /\b(?:japanese|japaneses|jap)\b/i],
  ['Spanish', /\bspanish\b/i],
  ['French', /\bfrench\b/i],
  ['German', /\bgerman\b/i],
  ['Korean', /\bkorean\b/i],
  ['Tamil', /\btamil\b/i],
  ['Telugu', /\btelugu\b/i],
  ['Portuguese', /\bportuguese\b/i],
  ['Chinese', /\bchinese\b/i],
  ['Kannada', /\bkannada\b/i],
  ['Malayalam', /\b(?:malayalam|malyalam)\b/i],
  ['Bengali', /\bbengali\b/i],
];

function cleanText(value = '') {
  return decodeHtml(String(value)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
  ).replace(/[\u00a0\s]+/g, ' ').trim();
}

function hasClass(element, pattern) {
  return pattern.test(`${element.attrs?.class || ''} ${element.attrs?.id || ''}`);
}

function firstImage(html) {
  const image = extractHtmlElements(html, 'img').find(node => {
    const src = node.attrs['data-lazy-src'] || node.attrs['data-src'] || node.attrs['data-original'] || node.attrs.src;
    return src && !/^data:image\//i.test(src);
  });
  if (!image) return { src: null, alt: '' };
  return {
    src: image.attrs['data-lazy-src'] || image.attrs['data-src'] || image.attrs['data-original'] || image.attrs.src,
    alt: image.attrs.alt || image.attrs.title || '',
  };
}

function linkedTerms(html, kind) {
  const classPattern = kind === 'categories'
    ? /(?:^|\s)(?:genres?|categories?|category-list|terms)(?:\s|$)/i
    : kind === 'tags'
      ? /(?:^|\s)(?:tags?|tag-list)(?:\s|$)/i
      : /(?:^|\s)(?:cast|cast-lst|loadactor|actors?)(?:\s|$)/i;
  const candidates = extractHtmlElements(html, ['span', 'div', 'ul', 'li', 'p'])
    .filter(element => hasClass(element, classPattern))
    .map(element => ({ element, links: extractLinks(element.innerHtml).filter(link => link.title) }))
    .filter(candidate => candidate.links.length)
    .sort((left, right) => left.element.html.length - right.element.html.length);
  const links = candidates[0]?.links || [];
  const unique = new Set();
  return links.filter(link => {
    if (unique.has(link.href)) return false;
    unique.add(link.href);
    return true;
  }).map(link => ({ name: cleanText(link.title), url: link.href }));
}

function scrapeEpisodeInfo(html, slug = '') {
  const titleHeading = extractHtmlElements(html, ['h1', 'h2'])
    .find(node => /(?:^|\s)entry-title(?:\s|$)/i.test(node.attrs.class || ''));
  const documentTitle = extractHtmlElements(html, 'title')[0]?.text || '';
  const title = cleanText(titleHeading?.text || documentTitle)
    .replace(/\s*[|–—-]\s*(?:tooniboy|toonstream).*$/i, '')
    .trim() || cleanText(slug.replace(/-\d{1,2}x\d{1,3}$/i, '').replace(/-/g, ' '));

  const thumbnailBlock = html.match(/<div\b[^>]*class=["'][^"']*post-thumbnail[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const thumbnail = firstImage(thumbnailBlock || html);
  const descriptionElement = extractHtmlElements(html, ['div', 'p'])
    .find(node => hasClass(node, /(?:^|\s)(?:description|entry-content|summary)(?:\s|$)/i));
  const description = cleanText(
    html.match(/<div\b[^>]*class=["'][^"']*description[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ||
    descriptionElement?.innerHtml || ''
  );
  const categoryBlock = html.match(/<(?:span|div)\b[^>]*class=["'][^"']*genres[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div)\s*>/i)?.[1] || '';
  const castBlock = html.match(/<(?:ul|div|p)\b[^>]*class=["'][^"']*(?:cast-lst|loadactor|cast)[^"']*["'][^>]*>([\s\S]*?)<\/(?:ul|div|p)\s*>/i)?.[1] || '';
  const categories = linkedTerms(html, 'categories').length
    ? linkedTerms(html, 'categories')
    : extractLinks(categoryBlock).filter(link => link.title).map(link => ({ name: cleanText(link.title), url: link.href }));
  const cast = linkedTerms(html, 'cast').length
    ? linkedTerms(html, 'cast')
    : extractLinks(castBlock).filter(link => link.title).map(link => ({ name: cleanText(link.title), url: link.href }));

  const ratingElement = extractHtmlElements(html, ['span', 'div'])
    .find(node => hasClass(node, /(?:^|\s)(?:vote|rating|score)(?:\s|$)/i));
  const ratingText = ratingElement?.text || cleanText(html);
  const rating = ratingText.match(/(?:TMDB|IMDb)\s*([\d]+(?:\.\d+)?)/i)?.[1] ||
    ratingText.match(/([\d]+(?:\.\d+)?)\s*(?:TMDB|IMDb)/i)?.[1] || '';
  const seasonEpisode = title.match(/\b(\d{1,2})\s*x\s*(\d{1,3})\b/i);
  const seriesTitle = title.replace(/\s*\d{1,2}\s*x\s*\d{1,3}\s*$/i, '').trim() ||
    cleanText(slug.replace(/-\d{1,2}x\d{1,3}$/i, '').replace(/-/g, ' '));

  return {
    title,
    seriesTitle,
    image: normalizeImage(thumbnail.src),
    imageAlt: thumbnail.alt,
    description,
    duration: html.match(/<span\b[^>]*class=["'][^"']*duration[^"']*["'][^>]*>(\d+)\s*min/i)?.[1] || '',
    year: html.match(/<span\b[^>]*class=["'][^"']*year[^"']*["'][^>]*>(\d{4})<\/span>/i)?.[1] ||
      html.match(/\b(?:release\s+year|year)\s*:?\s*(\d{4})\b/i)?.[1] || '',
    rating,
    categories,
    cast,
    episodeSeason: seasonEpisode ? Number(seasonEpisode[1]) : null,
    episodeIndex: seasonEpisode ? Number(seasonEpisode[2]) : null,
  };
}

function scrapeNavigation(html, episodes = [], slug = '') {
  const block = html.match(/<div\b[^>]*class=["'][^"']*epsdsnv[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const links = extractLinks(block);
  let previousEpisode = links.find(link => /previous/i.test(link.title))?.href || null;
  let nextEpisode = links.find(link => /next/i.test(link.title))?.href || null;
  let seriesPage = links.find(link => /\/series\//i.test(link.href))?.href || null;

  const current = episodes.findIndex(item => item.url.includes(slug));
  if (current >= 0) {
    previousEpisode ||= episodes[current - 1]?.url || null;
    nextEpisode ||= episodes[current + 1]?.url || null;
  }
  if (!seriesPage) {
    seriesPage = extractLinks(html).find(link => /\/series\//i.test(link.href) &&
      cleanText(link.title).toLowerCase() === cleanText(episodes[0]?.seriesTitle || '').toLowerCase())?.href || null;
  }
  return { previousEpisode, nextEpisode, seriesPage };
}

function scrapeSeasons(html) {
  const seasonElements = extractHtmlElements(html, ['a', 'button', 'option', 'li']);
  const seasons = new Map();
  for (const element of seasonElements) {
    const className = `${element.attrs.class || ''} ${element.attrs.id || ''}`;
    const label = cleanText(element.text);
    const explicitNumber = element.attrs['data-season'] || element.attrs['data-season-number'];
    const labelMatch = label.match(/^season\s*(\d+)\b/i) ||
      (element.tag !== 'li' && label.match(/\bseason\s*(\d+)\b/i));
    const number = Number(explicitNumber || labelMatch?.[1]);
    if (!Number.isInteger(number) || number < 1) continue;
    if (element.tag === 'li' && !explicitNumber && !/season|sel-temp/i.test(className) && !/^season\s*\d+$/i.test(label)) continue;
    if (!explicitNumber && element.tag !== 'li' && !labelMatch) continue;
    if (!seasons.has(number)) {
      seasons.set(number, {
        name: labelMatch ? `Season ${number}` : `Season ${number}`,
        seasonNumber: number,
        dataPost: element.attrs['data-post'] || '',
        dataSeason: String(number),
      });
    }
  }
  return [...seasons.values()].sort((left, right) => left.seasonNumber - right.seasonNumber);
}

function scrapeEpisodes(html) {
  const candidates = extractHtmlElements(html, 'li')
    .filter(item => /\/episode\//i.test(item.html) && /<img\b/i.test(item.html));
  const uniqueByUrl = new Map();
  for (const item of candidates) {
    const link = extractLinks(item.html).find(candidate => /\/episode\//i.test(candidate.href));
    if (!link) continue;
    const prior = uniqueByUrl.get(link.href);
    if (!prior || item.html.length < prior.element.html.length)
      uniqueByUrl.set(link.href, { element: item, link });
  }

  return [...uniqueByUrl.values()].sort((left, right) => left.element.start - right.element.start).map(({ element, link }) => {
    const image = firstImage(element.html);
    const text = cleanText(element.text);
    const numberMatch = text.match(/\b(\d{1,2})\s*x\s*(\d{1,3})\b/i) ||
      link.href.match(/\b(\d{1,2})x(\d{1,3})(?:\/|$)/i);
    const episodeNumber = numberMatch ? `${numberMatch[1]}x${numberMatch[2]}` : '';
    const heading = element.html.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]\s*>/i)?.[1] || '';
    const headingText = cleanText(heading);
    const title = headingText || (episodeNumber ? `Episode ${numberMatch[2]}` : '');
    const timeElement = extractHtmlElements(element.html, ['time', 'span'])
      .find(node => node.tag === 'time' || hasClass(node, /(?:^|\s)time(?:\s|$)/i));
    return {
      seasonNumber: numberMatch ? Number(numberMatch[1]) : null,
      episodeNumber,
      title,
      image: normalizeImage(image.src),
      time: timeElement?.text || '',
      url: link.href,
    };
  });
}

function detectedLanguages(text) {
  return LANGUAGES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

function scrapeDownloadServers(html, pageUrl = '') {
  const links = extractHtmlElements(html, 'a', { includeAncestors: true })
    .filter(element => /^download$/i.test(cleanText(element.text)) && element.attrs.href);
  const servers = [];
  const seen = new Set();
  for (const link of links) {
    const containers = link.ancestors.filter(ancestor =>
      ['li', 'div', 'article', 'tr', 'section'].includes(ancestor.tag) &&
      (ancestor.text.match(/\bdownload\b/gi) || []).length === 1 &&
      ancestor.text.length < 500
    );
    const context = containers.find(ancestor => ancestor.text.length > link.text.length) || containers[0];
    const label = cleanText(context?.text || link.text).replace(/\bdownload\b/gi, ' ').trim();
    const displayMatch = label.match(/(?:server|sever)?\s*#?\s*(\d{1,3})\b/i);
    const displayNumber = displayMatch ? Number(displayMatch[1]) : servers.length + 1;
    const nameWords = label.match(/[A-Za-z][A-Za-z0-9._'’+-]*/g) || [];
    const ignoredWord = /^(?:server|sever|download|hindi|english|eng|japanese|jap|spanish|french|german|korean|tamil|telugu|portuguese|chinese|kannada|malayalam|malyalam|bengali|multi|audio|sub|dub|2160p|1080p|720p|480p|360p|4k|8k|sd|hd|fhd|uhd)$/i;
    const name = nameWords.find(word => !ignoredWord.test(word) && !/^\d+$/.test(word)) || '';
    const quality = label.match(/\b(2160p|1080p|720p|480p|360p|4k|8k|uhd|fhd|hd|sd)\b/i)?.[1] || '';
    const languages = detectedLanguages(label);
    if (seen.has(link.attrs.href)) continue;
    // Skip hrefs that cannot be resolved to an absolute URL — leaking raw or
    // relative values here makes players fail at playback time.
    const absoluteSrc = absolutizeUrl(link.attrs.href, pageUrl);
    if (!absoluteSrc) continue;
    seen.add(link.attrs.href);
    servers.push({
      serverNumber: displayNumber,
      displayNumber,
      name,
      targetId: context?.attrs.id || null,
      isActive: /(?:^|\s)(?:on|active)(?:\s|$)/i.test(context?.attrs.class || ''),
      language: languages.join(', '),
      languages,
      quality,
      originalSrc: absoluteSrc,
      src: absoluteSrc,
      status: 'direct',
      playback: 'download',
      streamUrl: null,
    });
  }
  return servers;
}

/**
 * Resolve an embed page to its playable URL, in-process.
 *
 * NOTE: this used to call `${upstream-site}/api/embed` over HTTP — the *scraped
 * site's* origin (via getBaseUrl()), not this API's own host — so resolution
 * always 404'd and players were handed the raw wrapper page. The shared
 * resolver now does the work directly against the embed host, following
 * nested wrapper pages until it finds streamable media.
 *
 * Returns `{ src, status }` — `status` tells consumers whether the server is
 * actually playable ('resolved') or a dead/gutted host ('dead'/'no-media'/
 * 'unreachable') so they can skip it instead of failing at playback time.
 */
// Per-server resolution budget: hard ceiling so one slow embed host cannot
// push the whole episode handler past the serverless wall-clock limit.
const EMBED_DEADLINE_MS = 12_000;

function withDeadline(promise, ms, fallback) {
  return Promise.race([
    promise,
    new Promise(resolve => setTimeout(() => resolve(fallback), ms)),
  ]);
}

async function fetchEmbedUrl(originalUrl, referer = null) {
  try {
    const resolved = await resolveEmbed(originalUrl, { timeoutMs: 10_000, fetchTimeoutMs: 8_000, referer });
    // Direct media first — players can play a stream, not a wrapper page.
    return {
      src: resolved.video_url || resolved.iframe_src || null,
      status: resolved.status,
      videoUrl: resolved.video_url || null,
    };
  } catch {
    return { src: null, status: 'unreachable', videoUrl: null };
  }
}

// iframe src attributes that can carry a player URL, in priority order.
const IFRAME_SRC_ATTRS = ['src', 'data-src', 'data-lazy-src', 'data-embed', 'data-original', 'data-url'];

// Social/chrome widgets that are never video players.
const PLAYER_IFRAME_DENY_RE = /(?:facebook\.com\/plugins|platform\.twitter|recaptcha|google\.com\/(?:maps|recaptcha)|gravatar|disqus|doubleclick|googletagmanager|addthis|sharethis)/i;

/** Every playable-looking iframe on a page, de-duplicated, in document order. */
function playerIframes(html, pageUrl = '') {
  const out = [];
  const seen = new Set();
  for (const iframe of extractHtmlElements(html, 'iframe', { includeAncestors: true })) {
    const raw = IFRAME_SRC_ATTRS.map(attr => iframe.attrs[attr]).find(Boolean);
    // Clean entity-encoded srcs and resolve relative ones, otherwise the embed
    // lookup (and the player) receives an unusable URL.
    const src = absolutizeUrl(raw, pageUrl);
    if (!src || PLAYER_IFRAME_DENY_RE.test(src) || seen.has(src)) continue;
    seen.add(src);
    out.push({ iframe, src });
  }
  return out;
}

/** 'https://ravok.buzz/video/x' → 'Ravok' (used when a host ships no label). */
function hostLabel(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    const parts = host.split('.');
    const label = parts.length > 1 ? parts[parts.length - 2] : host;
    return label ? label.charAt(0).toUpperCase() + label.slice(1) : '';
  } catch {
    return '';
  }
}

function iframeLabel(iframe, src) {
  const attrs = iframe?.attrs || {};
  const declared = [attrs.title, attrs['data-name'], attrs['data-server'], attrs['data-provider'], attrs.name]
    .map(value => cleanText(value || ''))
    .find(value => value && value.length <= 40 && !/^iframe$/i.test(value));
  return declared || hostLabel(src);
}

/** Numeric key of a server switcher (`#options-1`, `tab="ln0"`, `data-tab="2"`). */
function serverTabKey(attrs = {}) {
  for (const value of [attrs.tab, attrs['data-tab'], attrs.href, attrs['data-target'], attrs['data-id']]) {
    const text = String(value || '');
    const match = text.match(/(?:^|[#\s_-])(?:options?|ln|server|tab)[-_]?(\d+)\s*$/i);
    if (match) return Number(match[1]);
  }
  return null;
}

/**
 * Server switchers that are not `#options-N` anchors — many themes use plain
 * spans/buttons (`<span tab="ln0" class="btn active">Play</span>`). Without
 * these the player list is invisible and the API falls back to download links.
 */
function serverTabs(html) {
  const tabs = [];
  const seen = new Set();
  for (const element of extractHtmlElements(html, ['a', 'span', 'button', 'li'])) {
    const attrs = element.attrs || {};
    if (!attrs.tab && !attrs['data-tab'] && !attrs['data-target'] && !/^#options-\d+$/i.test(attrs.href || '')) continue;
    const key = serverTabKey(attrs);
    if (key === null || seen.has(key)) continue;
    const label = cleanText(element.text);
    if (!label || label.length > 60) continue;
    seen.add(key);
    tabs.push({
      number: key,
      name: label.replace(/(?:server|sever)\s*\d+/i, '').trim() || label,
      isActive: /(?:^|\s)(?:on|active|current|selected)(?:\s|$)/i.test(attrs.class || ''),
    });
  }
  return tabs;
}

export async function scrapeIframeServers(html, pageUrl = '', apiBase = '') {
  const iframes = playerIframes(html, pageUrl);

  // Layout 1: anchors in the server list point at `#options-N` containers that
  // hold the matching iframe.
  const iframeMap = new Map();
  for (const { iframe, src } of iframes) {
    const option = iframe.ancestors.find(ancestor => /options-(\d+)/i.test(ancestor.attrs.id || ''));
    const id = option?.attrs.id?.match(/options-(\d+)/i)?.[1];
    if (id) iframeMap.set(id, src);
  }

  const serverBlock = html.match(/<ul\b[^>]*class=["'][^"']*aa-tbs\s+aa-tbs-video[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i)?.[1] || '';
  const anchors = extractHtmlElements(serverBlock, 'a');
  let serverData = anchors.flatMap(anchor => {
    const targetId = anchor.attrs.href?.match(/#(options-\d+)/i)?.[1];
    if (!targetId) return [];
    const text = cleanText(anchor.text);
    const number = text.match(/(?:server|sever)\s*(\d+)/i)?.[1] || targetId.match(/options-(\d+)/i)?.[1];
    const name = text.replace(/(?:server|sever)\s*\d+/i, '').trim();
    const key = targetId.match(/options-(\d+)/i)?.[1];
    return [{
      serverNumber: Number(key) || 0,
      displayNumber: Number(number) || 0,
      name,
      targetId,
      isActive: /(?:^|\s)(?:on|active)(?:\s|$)/i.test(anchor.attrs.class || ''),
      originalSrc: iframeMap.get(key) || '',
    }];
  });

  // Layout 1b: the server list exists but its iframes are not inside the
  // `#options-N` containers (the theme swaps a single shared player via JS).
  // Without this, every listed server keeps an empty src and resolves to
  // 'no-media' — a list of nine dead-looking servers in the UI.
  if (serverData.length) {
    const claimed = new Set(serverData.map(server => server.originalSrc).filter(Boolean));
    const spare = iframes.map(entry => entry.src).filter(src => !claimed.has(src));
    let cursor = 0;
    serverData = serverData.map(server => (
      server.originalSrc || !spare[cursor]
        ? server
        : { ...server, originalSrc: spare[cursor++] }
    ));
  }

  // A server list with no player anywhere means the page only offers download
  // links: report nothing here so the caller falls back to the real links
  // (status 'direct', playback 'download') instead of a wall of no-media rows.
  if (serverData.length && !serverData.some(server => server.originalSrc)) return [];

  // Layout 2: tabbed switchers (`tab="ln0"`) with the iframes emitted in the
  // same order — pair them positionally.
  // Layout 3: no server list at all; expose every player iframe so playback is
  // still possible instead of degrading to download links.
  if (!serverData.length && iframes.length) {
    const tabs = serverTabs(html);
    serverData = iframes.map(({ iframe, src }, index) => {
      const tab = tabs[index];
      return {
        serverNumber: tab?.number ?? index + 1,
        displayNumber: index + 1,
        name: tab?.name || iframeLabel(iframe, src),
        targetId: tab ? `ln${tab.number}` : null,
        isActive: tab ? tab.isActive : index === 0,
        originalSrc: src,
      };
    });
  }
  const resolved = await Promise.all(serverData.map(server =>
    server.originalSrc
      // The episode page is the Referer a real browser would send when it
      // loads the embed iframe — hotlink-protected hosts check for it.
      ? withDeadline(fetchEmbedUrl(server.originalSrc, pageUrl || null), EMBED_DEADLINE_MS, { src: null, status: 'timeout', videoUrl: null })
      : Promise.resolve(null)
  ));
  return serverData.map((server, index) => {
    const streamUrl = resolved[index]?.videoUrl
      ? streamProxyUrl(resolved[index].videoUrl, apiBase, server.originalSrc || undefined)
      : null;
    return {
      ...server,
      src: resolved[index]?.src || server.originalSrc,
      status: resolved[index]?.status ?? 'no-media',
      // How the frontend should play this server:
      //   'stream' — hand `streamUrl` to hls.js/video
      //   'iframe' — the player page resolves its own source at runtime
      //              (JW Player/WebSocket setups); embed `src` in an iframe
      //   null     — nothing playable was found (dead/unreachable/blocked)
      // Any server page that we could not reduce to direct media is still a
      // real player page a browser can embed (that is how the source site
      // plays them); `status` says whether the API could vouch for it.
      playback: streamUrl
        ? 'stream'
        // A parked/expired or offline host has nothing to embed either.
        : server.originalSrc && !['dead', 'unreachable'].includes(resolved[index]?.status ?? '')
          ? 'iframe'
          : null,
      streamUrl,
    };
  });
}

async function scrapeServers(html, pageUrl = '', apiBase = '') {
  const iframeServers = await scrapeIframeServers(html, pageUrl, apiBase);
  return iframeServers.length ? iframeServers : scrapeDownloadServers(html, pageUrl);
}

function scrapeSeriesTerms(html, kind) {
  return linkedTerms(html, kind);
}

function parseSeriesMetadata(html) {
  const categories = scrapeSeriesTerms(html, 'categories');
  const cast = scrapeSeriesTerms(html, 'cast');
  const tags = scrapeSeriesTerms(html, 'tags');
  const seasons = scrapeSeasons(html);
  const text = cleanText(html);
  const rating = text.match(/(?:TMDB|IMDb)\s*([\d]+(?:\.\d+)?)/i)?.[1] ||
    text.match(/([\d]+(?:\.\d+)?)\s*(?:TMDB|IMDb)/i)?.[1] || '';
  const year = html.match(/<span\b[^>]*class=["'][^"']*year[^"']*["'][^>]*>(\d{4})<\/span>/i)?.[1] || '';
  return { categories, cast, tags, seasons, rating, year };
}

function normalizedTitle(value = '') {
  return cleanText(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function seriesSlugFromUrl(url = '') {
  const match = decodeHtml(url).match(/\/series\/([^/?#]+)\/?(?:[?#]|$)/i);
  return match?.[1] || '';
}

async function fetchRelatedSeriesMetadata(html, seriesTitle) {
  if (!seriesTitle) return null;
  try {
    const wanted = normalizedTitle(seriesTitle);
    const directLinks = extractLinks(html).filter(link => /\/series\//i.test(link.href));
    let candidate = directLinks.find(link => normalizedTitle(link.title) === wanted);

    if (!candidate) {
      const searchPath = `/s?q=${encodeURIComponent(seriesTitle)}`;
      const searchPage = await fetchPage(searchPath);
      const results = scrapeMediaList(searchPage.html);
      candidate = results.find(item =>
        item.contentType === 'series' && normalizedTitle(item.title) === wanted
      ) || results.find(item =>
        item.contentType === 'series' && normalizedTitle(item.title).startsWith(wanted)
      );
      if (candidate?.url) candidate = { href: candidate.url, title: candidate.title };
    }

    const slug = seriesSlugFromUrl(candidate?.href || '');
    if (!slug) return null;
    const { html: seriesHtml } = await fetchPage(`/series/${slug}/`);
    return { slug, url: `/series/${slug}/`, ...parseSeriesMetadata(seriesHtml) };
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

    const { html, baseUrl } = await fetchPage(`/episode/${slug}/`);
    const pageUrl = `${baseUrl}/episode/${slug}/`;
    const apiBase = new URL(request.url).origin;
    const episodeInfo = scrapeEpisodeInfo(html, slug);
    const seasons = scrapeSeasons(html);
    const episodes = scrapeEpisodes(html);
    const servers = await scrapeServers(html, pageUrl, apiBase);
    const needsSeriesMetadata = !episodeInfo.categories.length || !episodeInfo.cast.length || !seasons.length;
    const seriesMetadata = needsSeriesMetadata
      ? await fetchRelatedSeriesMetadata(html, episodeInfo.seriesTitle)
      : null;

    if (seriesMetadata) {
      if (!episodeInfo.categories.length) episodeInfo.categories = seriesMetadata.categories;
      if (!episodeInfo.cast.length) episodeInfo.cast = seriesMetadata.cast;
      if (!episodeInfo.rating) episodeInfo.rating = seriesMetadata.rating;
      if (!episodeInfo.year) episodeInfo.year = seriesMetadata.year;
    }

    const finalSeasons = seasons.length ? seasons : (seriesMetadata?.seasons || []);
    const categories = episodeInfo.categories;
    const categoryLanguages = categories.flatMap(category => detectedLanguages(category.name));
    const serverLanguages = servers.flatMap(server => server.languages || []);
    const languages = [...new Set([...categoryLanguages, ...serverLanguages])];
    const navigation = scrapeNavigation(html, episodes, slug);
    if (seriesMetadata?.url) navigation.seriesPage = seriesMetadata.url;

    return json({
      success: true,
      data: {
        baseUrl,
        episodeUrl: `${baseUrl}/episode/${slug}/`,
        episodeSlug: slug,
        pageType: 'episode',
        scrapedAt: new Date().toISOString(),
        title: episodeInfo.title,
        image: episodeInfo.image,
        imageAlt: episodeInfo.imageAlt,
        description: episodeInfo.description,
        duration: episodeInfo.duration,
        year: episodeInfo.year,
        rating: episodeInfo.rating,
        categories,
        cast: episodeInfo.cast,
        languages,
        navigation,
        seasons: finalSeasons,
        episodes,
        servers,
        ...(seriesMetadata?.slug ? { seriesSlug: seriesMetadata.slug } : {}),
      },
      stats: {
        totalServersAvailable: servers.length,
        serversReturned: servers.length,
        castCount: episodeInfo.cast.length,
        categoriesCount: categories.length,
        languagesCount: languages.length,
        seasonsCount: finalSeasons.length,
        episodesCount: episodes.length,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}

export {
  scrapeEpisodeInfo,
  scrapeEpisodes,
  scrapeSeasons,
  scrapeDownloadServers,
  parseSeriesMetadata,
  detectedLanguages,
};
