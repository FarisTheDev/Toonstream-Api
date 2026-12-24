/**
 * lib/animesalt.js — AnimeSalt (animesalt.cx): the Hindi/Tamil/Telugu dub
 * catalogue, on the ToroFilm WordPress theme, with direct HLS playback.
 *
 * The whole chain is plain HTML plus two POSTs:
 *
 *   1. Search    GET  /?s=<text>                → <article> with /series/<slug>/
 *   2. Season    POST /wp-admin/admin-ajax.php
 *                     action=action_select_season&season=<n>&post=<id>
 *                                                → the <li> of every episode
 *   3. Episode   GET  /episode/<slug>-<S>x<E>/  → <iframe src="https://<cdn>/video/<hash>">
 *                                                 plus a multi-language player whose
 *                                                 track list is base64 JSON
 *   4. Stream    POST https://<cdn>/player/index.php?data=<hash>&do=getVideo
 *                     hash=<hash>&r=<referer>
 *                                                → {hls:true, videoSource:"…/master.m3u8?md5=…"}
 *
 * Two properties make this source unlike the others in this repo:
 *
 *   • The final URL is SIGNED AND IP-BOUND. nginx `secure_link` hashes the
 *     caller's `remote_addr` with the `expires` stamp, so a manifest fetched by
 *     this API only works for this API. It must therefore be fetched once,
 *     server-side, and re-served through /api/stream — never handed to the
 *     browser raw. It is also why responses built from it are `no-store`:
 *     caching a signed URL hands the next visitor a broken link.
 *
 *   • Cloudflare "Super Bot Fight Mode" can challenge datacenter IPs on the
 *     HTML pages (the CDN is a separate host and is not challenged). If that
 *     happens, point ANIMESALT_PROXY at a Cloudflare Worker that forwards to
 *     this host — Workers are never challenged because they run inside
 *     Cloudflare's own network. The HTML parser is unchanged either way.
 *
 * Evidence rule: a host that answers `getVideo` with no playable URL is
 * 'no-media' (the host's own answer). A host we could not reach at all is
 * 'unreachable', which describes the checking machine — not the host.
 */

import { resolveEmbed } from './embed.js';
import { normalizeTitle } from './anilist.js';
import { cookieHeaderFromMap, parseSetCookiePairs } from './scrape.js';

export const DEFAULT_BASE = 'https://animesalt.cx';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 20_000;
const AJAX_PATH = '/wp-admin/admin-ajax.php';
const SHORTENER_GATE = /short\.icu|shrinkme|gplinks|earn4link|clicksfly|tnlink|urlshort/i;

/* ------------------------------- configuration ---------------------------- */

export function animesaltBase(env = process.env) {
  return String(env?.ANIMESALT_BASE || DEFAULT_BASE).replace(/\/+$/, '');
}

/**
 * Optional forwarder in front of the HTML pages — either a path-preserving
 * proxy (`https://my-worker.dev` → `https://my-worker.dev/series/x/`) or a
 * `?url=` style gateway (`https://my-worker.dev/?url={url}`).
 */
export function animesaltProxy(env = process.env) {
  return String(env?.ANIMESALT_PROXY || '').replace(/\/+$/, '');
}

function viaProxy(url, env) {
  const proxy = animesaltProxy(env);
  if (!proxy) return url;
  if (proxy.includes('{url}')) return proxy.replace('{url}', encodeURIComponent(url));
  const { pathname, search } = new URL(url);
  return `${proxy}${pathname}${search}`;
}

/* ---------------------------------- fetch --------------------------------- */

/**
 * getVideo answers with a JSON-ish object that uses SINGLE quotes
 * (`{'hls':true,'videoImage':'…','videoSource':'…'}`), which `JSON.parse`
 * rejects. Try a real parse first, then a quote swap, then field-by-field.
 */
export function parseLoosePayload(text = '') {
  const raw = String(text).trim();
  if (!raw) throw new Error('empty payload');
  try {
    return JSON.parse(raw);
  } catch { /* fall through */ }

  const swapped = raw.replace(/'/g, '"');
  try {
    return JSON.parse(swapped);
  } catch { /* fall through */ }

  const payload = {};
  const source = raw.match(/["']?videoSource["']?\s*:\s*["']([^"']+)["']/);
  if (source) payload.videoSource = source[1];
  const flag = raw.match(/["']?hls["']?\s*:\s*(true|false)/i);
  if (flag) payload.hls = flag[1].toLowerCase() === 'true';
  if (!payload.videoSource) throw new Error('no videoSource in payload');
  return payload;
}

/** Structural facts about an HTML answer — enough to know what a page is. */
function htmlHints(text = '') {
  return {
    title: (text.match(/<title[^>]*>([^<]*)/i)?.[1] || '').trim().slice(0, 80),
    packed: /eval\(function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k/.test(text),
    m3u8: /\.m3u8/i.test(text),
    iframe: /<iframe/i.test(text),
    jwplayer: /jwplayer/i.test(text),
    sources: /["']?(?:sources|videoSource|file)["']?\s*[:=]/i.test(text),
  };
}

function requestHeaders(url, referer, { origin, cookie, xhr } = {}) {
  const headers = {
    'user-agent': UA,
    accept: xhr
      ? 'application/json, text/javascript, */*; q=0.01'
      : 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'accept-language': 'en-US,en;q=0.9',
    'cache-control': 'no-cache',
  };
  if (referer) headers.referer = referer;
  else {
    const { origin: derived } = new URL(url);
    headers.referer = `${derived}/`;
    headers.origin = derived;
  }
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  if (xhr) headers['x-requested-with'] = 'XMLHttpRequest';
  return headers;
}

export class UpstreamError extends Error {
  constructor(status, url, kind) {
    super(status
      ? `AnimeSalt answered ${status} for ${url}`
      : `This server could not reach ${url}`);
    this.name = 'UpstreamError';
    this.status = status;
    this.url = url;
    this.kind = kind;
  }
}

async function requestDetailed(url, {
  env, referer, method = 'GET', body, timeoutMs = FETCH_TIMEOUT_MS, tolerateError = false,
  origin, cookie, xhr,
} = {}) {
  const headers = requestHeaders(url, referer, { origin, cookie, xhr });
  if (body) headers['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
  const target = viaProxy(url, env);

  let res;
  try {
    res = await fetch(target, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new UpstreamError(0, target, error?.name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }

  const text = await res.text().catch(() => '');
  const contentType = res.headers.get('content-type') || '';
  if (!res.ok && !tolerateError) {
    // 403 with the challenge headers is Cloudflare's bot fight, not a missing
    // page — the caller can fix it with ANIMESALT_PROXY, so say so precisely.
    const challenge = /just a moment|cf-mitigated|challenge-platform|enable javascript and cookies/i.test(text);
    throw new UpstreamError(res.status, target, challenge ? 'challenge' : 'http');
  }
  return {
    text,
    status: res.status,
    contentType,
    ok: res.ok,
    setCookies: typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [],
  };
}

async function request(url, options = {}) {
  return (await requestDetailed(url, options)).text;
}

/* --------------------------------- parsing -------------------------------- */

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(value = '') {
  return String(value).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
    const key = name.toLowerCase();
    if (NAMED_ENTITIES[key]) return NAMED_ENTITIES[key];
    if (key.startsWith('#x')) return safeFromCodePoint(parseInt(key.slice(2), 16), whole);
    if (key.startsWith('#')) return safeFromCodePoint(parseInt(key.slice(1), 10), whole);
    return whole;
  });
}

function safeFromCodePoint(code, fallback) {
  try {
    return Number.isFinite(code) ? String.fromCodePoint(code) : fallback;
  } catch {
    return fallback;
  }
}

export function stripTags(html = '') {
  return decodeEntities(String(html).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function firstMatch(value, patterns) {
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match?.[1]) return match[1];
  }
  return '';
}

/** `/series/<slug>/` → `<slug>`, tolerant of absolute and relative hrefs. */
export function seriesSlugFromHref(href = '') {
  const match = String(href).match(/\/series\/([^/?#"']+)/i);
  return match ? match[1] : '';
}

/** `/episode/<slug>-<S>x<E>/` → the three parts, or null. */
export function parseEpisodeSlug(slug = '') {
  const clean = String(slug).trim().replace(/^.*\/episode\//i, '').replace(/[/?#].*$/, '');
  const match = clean.match(/^(.+?)-(\d+)x(\d+)$/i);
  if (!match) return null;
  return { seriesSlug: match[1], season: Number(match[2]), episode: Number(match[3]), slug: clean };
}

/**
 * Poster grid items from a listing/search page.
 * ToroFilm renders each card as an <article>; the fallback link scan keeps the
 * function useful even if the theme drops the wrapper.
 */
export function parseCards(html = '', base = DEFAULT_BASE) {
  const cards = new Map();
  const push = (card) => {
    if (card.slug && !cards.has(card.slug)) cards.set(card.slug, card);
  };

  for (const match of String(html).matchAll(/<article\b[\s\S]*?<\/article>/gi)) {
    const chunk = match[0];
    const href = firstMatch(chunk, [/href="([^"]*\/series\/[^"]+)"/i, /href='([^']*\/series\/[^']+)'/i]);
    const slug = seriesSlugFromHref(href);
    if (!slug) continue;
    const title = stripTags(firstMatch(chunk, [
      /<h2[^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i,
      /<h3[^>]*>([\s\S]*?)<\/h3>/i,
      /<h2[^>]*>([\s\S]*?)<\/h2>/i,
    ])) || stripTags(chunk.split('</a>')[0]);
    const image = firstMatch(chunk, [
      /<img[^>]+data-src="([^"]+)"/i,
      /<img[^>]+src="([^"]+)"/i,
    ]);
    const year = firstMatch(chunk, [
      /\/category\/year\/(\d{4})\//i,
      /annee-(\d{4})/i,
      /class="[^"]*(?:date|year)[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*((?:19|20)\d{2})/i,
      // A card is small enough that a bare 4-digit year in it is the year; this
      // narrow fallback is deliberately NOT used on whole series pages.
      /\b((?:19|20)\d{2})\b/,
    ]);
    push({
      slug,
      title: title || slug.replace(/-/g, ' '),
      href: `#/hindi?slug=${slug}`,
      url: `${base}/series/${slug}/`,
      image: absoluteImage(image),
      year: year ? Number(year) : null,
      source: 'animesalt',
    });
  }

  if (cards.size === 0) {
    for (const match of String(html).matchAll(/href="([^"]*\/series\/[^"#?]+)"/gi)) {
      const slug = seriesSlugFromHref(match[1]);
      push({
        slug,
        title: slug.replace(/-/g, ' '),
        href: `#/hindi?slug=${slug}`,
        url: `${base}/series/${slug}/`,
        image: null,
        year: null,
        source: 'animesalt',
      });
    }
  }

  return [...cards.values()];
}

/** Season buttons: `data-post="1258" data-season="2"` in either attribute order. */
export function parseSeasonButtons(html = '') {
  const found = new Map();
  const source = String(html);
  for (const match of source.matchAll(/data-post=["'](\d+)["'][^>]*?data-season=["'](\d+)["']/gi)) {
    found.set(Number(match[2]), { season: Number(match[2]), post: Number(match[1]) });
  }
  for (const match of source.matchAll(/data-season=["'](\d+)["'][^>]*?data-post=["'](\d+)["']/gi)) {
    if (!found.has(Number(match[1]))) found.set(Number(match[1]), { season: Number(match[1]), post: Number(match[2]) });
  }
  return [...found.values()].sort((a, b) => a.season - b.season);
}

/** Episode `<li>` list — from a series page or a season AJAX response. */
export function parseEpisodes(html = '', season = null) {
  const episodes = [];
  const chunks = String(html).match(/<li\b[\s\S]*?<\/li>/gi) || [];

  for (const chunk of chunks) {
    const href = firstMatch(chunk, [/href="([^"]*\/episode\/[^"]+)"/i, /href='([^']*\/episode\/[^']+)'/i]);
    if (!href) continue;
    const parsed = parseEpisodeSlug(href);
    const number = Number(firstMatch(chunk, [/num-epi[^>]*>\s*(\d+)/i])) || parsed?.episode || 0;
    if (!number) continue;
    const title = stripTags(firstMatch(chunk, [
      /<h2[^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i,
      /<h3[^>]*>([\s\S]*?)<\/h3>/i,
    ])) || `Episode ${number}`;
    const image = firstMatch(chunk, [/<img[^>]+data-src="([^"]+)"/i, /<img[^>]+src="([^"]+)"/i]);
    episodes.push({
      number,
      title,
      image: image || null,
      slug: parsed?.slug || '',
      season: parsed?.season ?? (season ?? null),
      href: `#/hindi/watch?episode=${parsed?.slug || ''}`,
    });
  }

  const seen = new Set();
  return episodes
    .filter(episode => (seen.has(episode.number) ? false : seen.add(episode.number)))
    .sort((a, b) => a.number - b.number);
}

/**
 * CDN embeds: `https://<cdn>/video/<hash>`. The host was `as-cdnNN.top` and is
 * `ravok.buzz`-style domains now, so no host name is hard-coded.
 */
export function parseCdnEmbeds(html = '') {
  const embeds = [];
  const seen = new Set();
  for (const match of String(html).matchAll(/https:\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})\/video\/([a-z0-9]{8,64})/gi)) {
    const key = `${match[1]}/${match[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    embeds.push({ host: match[1], hash: match[2], embedUrl: `https://${match[1]}/video/${match[2]}` });
  }
  return embeds;
}

export function decodeBase64(value = '') {
  const clean = String(value).replace(/[^A-Za-z0-9+/=]/g, '');
  if (!clean) return '';
  try {
    if (typeof atob === 'function') return atob(clean);
    return Buffer.from(clean, 'base64').toString('binary');
  } catch {
    return '';
  }
}

/**
 * The multi-language player carries `[{language, link}]` as base64. Those links
 * sit behind a URL shortener, so they are reported (with their language) but
 * never claimed as playable.
 */
export function parseMultiLangTracks(html = '') {
  const match = String(html).match(/multi-lang-plyr\/player\.php\?data=([A-Za-z0-9+/=%]+)/i);
  if (!match) return [];
  const raw = decodeBase64(decodeURIComponent(match[1]));
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .map(item => ({
      language: String(item?.language || item?.lang || '').trim(),
      link: String(item?.link || item?.url || '').trim(),
    }))
    .filter(item => item.language || item.link)
    .map(item => ({ ...item, gated: SHORTENER_GATE.test(item.link) }));
}

/**
 * Best title match among AnimeSalt cards for a title from another catalogue
 * (Tooniboy, AniList). AnimeSalt names posts after the show, so normalised
 * equality or a strong token overlap is enough; anything weaker returns null
 * rather than sending someone to the wrong series.
 */
export function matchSeries(cards = [], title = '') {
  // Clean both sides: an incoming title may still carry an episode marker, and
  // a post title may carry the year or a trailing dash.
  const target = normalizeTitle(cleanSeriesTitle(title));
  if (!target) return null;
  const targetTokens = new Set(target.split(' ').filter(Boolean));

  let best = null;
  for (const card of cards) {
    const norm = normalizeTitle(cleanSeriesTitle(card?.title || ''));
    if (!norm) continue;
    let score;
    if (norm === target) score = 100;
    else if (norm.startsWith(target) || target.startsWith(norm)) score = 70;
    else {
      const tokensB = new Set(norm.split(' ').filter(Boolean));
      const shared = [...targetTokens].filter((word) => tokensB.has(word)).length;
      score = Math.round((shared * 2 / (targetTokens.size + tokensB.size)) * 50);
    }
    if (!best || score > best.score) best = { card, score };
  }
  return best && best.score >= 40 ? best : null;
}

/**
 * A 100 is the same show under different punctuation. A 70 is "one is a prefix
 * of the other", which is only safe in one direction: asking for "Naruto" and
 * being handed "Naruto Shippuden" is a fair guess, but asking for
 * "Naruto: Shippuden" and being handed "Naruto" is a different series — never
 * settle for the shorter, more general title.
 */
export function isConfidentMatch(match, title = '') {
  if (!match || !match.card) return false;
  if (match.score >= 100) return true;
  if (match.score < 70) return false;
  return normalizeTitle(match.card.title).length >= normalizeTitle(title).length;
}

const HINDI_FILLER = /\b(?:season|part|cour|the|of|and)\b/gi;

/**
 * WordPress search is literal: `?s=Naruto: Shippuden` answers nothing while
 * `?s=naruto` answers everything. So a title is tried in progressively looser
 * forms, and the first form that returns a confident match wins.
 */
/**
 * A title borrowed from another catalogue arrives with luggage: an episode
 * marker ("Naruto Shippūden 19x400"), a macron over a vowel, a trailing "|".
 * None of that exists in AnimeSalt's post titles, so strip it before matching —
 * after this, "Naruto Shippūden 19x400" and "Naruto Shippuden" are the same
 * string, which is exactly the match that was being missed.
 */
export function cleanSeriesTitle(value = '') {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')      // Shippūden → Shippuden
    .replace(/\bS(?:eason)?\s?\d+\s*[E:.\s]\s*\d+\b/gi, ' ')   // S19E400
    .replace(/\b\d+\s*[xX×]\s*\d+\b/g, ' ')                 // 19x400
    .replace(/\b(?:episode|ep)\s*\d+\b/gi, ' ')              // Episode 400
    .replace(/[\s|·—–-]+$/g, '')                           // trailing separators
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function searchAttempts(title = '') {
  const base = cleanSeriesTitle(title);
  if (!base) return [];
  const attempts = [];
  const add = (value) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    if (text && !attempts.includes(text)) attempts.push(text);
  };

  add(base);
  const plain = base.replace(/[:'"!?.,]/g, ' ').replace(/\s+/g, ' ').trim();
  add(plain);
  add(plain.replace(HINDI_FILLER, ' ').replace(/\s+/g, ' ').trim());
  const words = (plain || base).split(' ').filter(Boolean);
  if (words.length > 2) add(words.slice(0, 2).join(' '));
  if (words.length > 1) add(words[0]);
  return attempts.slice(0, 5);
}

/**
 * "This Tooniboy episode, but on AnimeSalt": title → series → `<slug>-<s>x<e>`.
 * The two catalogues name things differently often enough that a blind slug
 * swap would be wrong, so the match is made explicitly and reported with the
 * score it earned.
 */
export async function resolveHindiEpisode({ title, season = 1, episode = 1, env } = {}) {
  const wanted = cleanSeriesTitle(title);
  if (!wanted) throw new Error('A title is required.');
  const seasonNo = Math.max(1, Math.floor(Number(season)) || 1);
  const episodeNo = Math.max(1, Math.floor(Number(episode)) || 1);

  let items = [];
  const attempts = searchAttempts(wanted);
  const stripped = attempts.find((attempt) => attempt !== wanted) || wanted;

  for (const query of attempts) {
    const found = await searchAnimeSalt(query, { env });
    if (!items.length) items = found.items;
    const match = matchSeries(found.items, wanted);
    if (isConfidentMatch(match, wanted)) {
      const slug = `${match.card.slug}-${seasonNo}x${episodeNo}`;
      return {
        seriesSlug: match.card.slug,
        seriesTitle: match.card.title,
        score: match.score,
        season: seasonNo,
        episode: episodeNo,
        episodeSlug: slug,
        href: `#/hindi/watch?episode=${slug}`,
        searchedAs: query,
      };
    }
  }

  const fallback = matchSeries(items, wanted);
  const nearSlug = fallback ? `${fallback.card.slug}-${seasonNo}x${episodeNo}` : null;
  return {
    matched: false,
    query: wanted,
    searchedAs: attempts[attempts.length - 1],
    candidates: (items || []).slice(0, 8).map((item) => item.title),
    href: `#/hindi?search=${encodeURIComponent(stripped || wanted)}`,
    // Even a rejected match is useful when it is the closest thing there is:
    // hand back a destination, with the score it earned, so the panel can offer
    // one click instead of a search box.
    ...(fallback
      ? {
        nearMiss: fallback.card.title,
        nearMissSlug: nearSlug,
        nearMissHref: `#/hindi/watch?episode=${nearSlug}`,
        score: fallback.score,
      }
      : {}),
  };
}

/** Series page metadata: title, poster, year, synopsis, languages, genres. */
export function parseSeriesMeta(html = '', slug = '') {
  const source = String(html);
  const title = stripTags(firstMatch(source, [
    /<h1[^>]*class="[^"]*(?:entry-title|title)[^"]*"[^>]*>([\s\S]*?)<\/h1>/i,
    /<h1[^>]*>([\s\S]*?)<\/h1>/i,
    /<title>([^<]*)</i,
  ])).replace(/\s*[-|–]\s*Anime Salt.*$/i, '');

  const posterCandidates = [
    firstMatch(source, [/<div[^>]*class="[^"]*poster[^"]*"[^>]*>[\s\S]{0,400}?<img[^>]+(?:data-src|src)="([^"]+)"/i]),
    firstMatch(source, [/<img[^>]+class="[^"]*poster[^"]*"[^>]+src="([^"]+)"/i]),
    firstMatch(source, [/<img[^>]+src="((?:https?:)?\/\/image\.tmdb\.org\/[^"]+)"/i]),
    firstMatch(source, [/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i]),
  ].filter(Boolean);
  // The theme's own uploads are logos/banners, not covers.
  const poster = posterCandidates.find(value => !/wp-content\/uploads|logo|favicon/i.test(value)) || null;

  const overview = stripTags(firstMatch(source, [
    /<div[^>]*class="[^"]*description[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<div[^>]*class="[^"]*(?:entry-content|synopsis)[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<meta[^>]+property="og:description"[^>]+content="([^"]*)"/i,
    /<meta[^>]+name="description"[^>]+content="([^"]*)"/i,
  ]));

  // Only a real year link counts; a loose "20\d\d" match picks up copyright
  // lines and ad scripts, which is how one series came back as "2025".
  const yearMatch = source.match(/\/category\/year\/(\d{4})\//i) || source.match(/annee-(\d{4})/i);
  const languages = [...source.matchAll(/\/category\/language\/([a-z-]+)\//gi)]
    .map(match => titleCase(match[1]))
    .filter((value, index, all) => all.indexOf(value) === index);
  const genres = [...source.matchAll(/\/category\/genre\/([a-z0-9-]+)\//gi)]
    .map(match => titleCase(match[1]))
    .filter((value, index, all) => all.indexOf(value) === index);

  return {
    slug: slug || seriesSlugFromHref(source),
    title,
    poster: absoluteImage(poster),
    overview,
    year: yearMatch ? Number(yearMatch[1]) : null,
    languages,
    genres,
    seasons: parseSeasonButtons(source),
  };
}

/** `//image.tmdb.org/x.jpg` → `https://image.tmdb.org/x.jpg` (a `file://` page
 * cannot resolve a protocol-relative URL). */
export function absoluteImage(value) {
  const url = String(value || '').trim();
  if (!url) return null;
  if (url.startsWith('//')) return `https:${url}`;
  if (/^https?:\/\//i.test(url)) return url;
  return null;
}

function titleCase(value = '') {
  return String(value)
    .split('-')
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/* --------------------------------- network -------------------------------- */

export async function searchAnimeSalt(query, { env } = {}) {
  const base = animesaltBase(env);
  const html = await request(`${base}/?s=${encodeURIComponent(query)}`, { env, referer: `${base}/` });
  return { query, items: parseCards(html, base) };
}

export async function popularAnimeSalt({ env, page = 1 } = {}) {
  const base = animesaltBase(env);
  const path = Number(page) > 1 ? `/page/${Number(page)}/` : '/';
  const html = await request(`${base}${path}`, { env, referer: `${base}/` });
  return { page: Number(page) || 1, items: parseCards(html, base) };
}

export async function seriesAnimeSalt(slug, { env, season } = {}) {
  const base = animesaltBase(env);
  const url = `${base}/series/${encodeURIComponent(slug)}/`;
  const html = await request(url, { env, referer: `${base}/` });
  const meta = parseSeriesMeta(html, slug);
  const first = meta.seasons[0]?.season ?? 1;
  const wanted = Number(season) > 0 ? Number(season) : first;
  let episodes = parseEpisodes(html, wanted);

  // The series page only carries the first season; every other season is one
  // POST away, keyed by the post id on its season button.
  const button = meta.seasons.find(item => item.season === wanted);
  if (button && (episodes.length === 0 || meta.seasons.length > 1)) {
    const chunk = await requestSeason(button.post, wanted, { env, base, referer: url });
    const fromAjax = parseEpisodes(chunk, wanted);
    if (fromAjax.length) episodes = fromAjax;
  }

  return {
    ...meta,
    season: wanted,
    seasonList: meta.seasons.map(item => ({ season: item.season, post: item.post })),
    episodes,
    url,
  };
}

async function requestSeason(post, season, { env, base, referer }) {
  return request(`${base}${AJAX_PATH}`, {
    env,
    referer,
    method: 'POST',
    body: `action=action_select_season&season=${encodeURIComponent(season)}&post=${encodeURIComponent(post)}`,
  });
}

/**
 * `getVideo` needs the CDN's own `/video/<hash>` page as Referer, and the
 * answer is signed for THIS machine — see the header comment.
 */
export async function resolveCdnSource(embed, { env, referer, debug = false } = {}) {
  const url = `https://${embed.host}/player/index.php?data=${encodeURIComponent(embed.hash)}&do=getVideo`;
  const embedPage = `https://${embed.host}/video/${embed.hash}`;
  const origin = `https://${embed.host}`;

  // The CDN behaves like its own page: it wants the player page's cookies and
  // an XHR-shaped request. Prime the jar first — a bare POST from a datacenter
  // is answered with the page shell (200 text/html) instead of JSON.
  let cookie = '';
  try {
    const prime = await requestDetailed(embedPage, { env, referer: referer || origin, tolerateError: true });
    cookie = cookieHeaderFromMap(parseSetCookiePairs(prime.setCookies));
  } catch {
    // a priming failure is not fatal; the POST below may still work
  }

  let res;
  try {
    res = await requestDetailed(url, {
      env,
      // The CDN's own video page is the Referer a real player sends; the site
      // page travels in the POST body as `r`.
      referer: embedPage,
      origin,
      cookie: cookie || undefined,
      xhr: true,
      method: 'POST',
      body: `hash=${encodeURIComponent(embed.hash)}&r=${encodeURIComponent(referer || '')}`,
      tolerateError: true,
    });
  } catch (error) {
    return { status: error?.status === 0 ? 'unreachable' : 'no-media', error: error?.message };
  }

  const probe = {
    httpStatus: res.status,
    contentType: res.contentType,
    bytes: res.text.length,
    cookies: cookie ? cookie.split('; ').length : 0,
    // Printable ASCII only: this is read through logs and JSON viewers, and
    // control characters make the answer unreadable exactly when it matters.
    snippet: debug
      ? res.text.replace(/[^\x20-\x7E]+/g, ' ').replace(/"/g, "'").replace(/\s+/g, ' ').trim().slice(0, 140)
      : undefined,
    hints: debug ? htmlHints(res.text) : undefined,
  };

  let payload;
  try {
    payload = parseLoosePayload(res.text);
  } catch {
    // The CDN stopped answering JSON at some point — what comes back now is a
    // full HTML player page (200, ~17 KB). That is still a player this repo
    // knows how to read, so hand it to the generic resolver rather than
    // reporting a dead host.
    const fallback = await resolveCdnPage(embedPage, { env, referer, debug });
    if (fallback.mediaUrl) return { ...fallback, probe: { ...probe, via: 'player-page' } };
    return {
      status: 'no-media',
      error: res.ok ? 'getVideo returned HTML with no readable source' : `getVideo answered ${res.status}`,
      probe: { ...probe, via: 'player-page', resolver: fallback.status },
    };
  }

  const candidates = [];
  if (payload?.videoSource) candidates.push({ url: payload.videoSource, label: payload.hls ? 'HLS' : 'Direct' });
  for (const source of Array.isArray(payload?.videoSources) ? payload.videoSources : []) {
    if (source?.file) candidates.push({ url: source.file, label: source.label || source.type || 'Direct' });
  }
  const playable = candidates.find(candidate => /\.(?:m3u8|mp4)(?:$|[?#])/i.test(candidate.url)) || candidates[0];
  if (!playable) {
    const fallback = await resolveCdnPage(embedPage, { env, referer, debug });
    if (fallback.mediaUrl) return { ...fallback, probe: { ...probe, via: 'player-page' } };
    return { status: 'no-media', error: 'getVideo named no source', probe };
  }

  return {
    status: 'direct',
    probe,
    // The CDN's WAF wants the player page's cookie on the manifest request as
    // well; /api/stream accepts it as `cookie=`.
    cookie: cookie || null,
    mediaUrl: playable.url,
    hls: /\.m3u8(?:$|[?#])/i.test(playable.url),
    label: playable.label,
    signed: /[?&](?:md5|expires|token)=/i.test(playable.url),
  };
}

/**
 * Read the CDN's own `/video/<hash>` page with the repo's generic embed
 * resolver: iframes, packed JS, player-API JSON, signed paths without an
 * extension. This is what keeps the source alive when `getVideo` changes shape.
 */
async function resolveCdnPage(embedPage, { env, referer, debug = false } = {}) {
  try {
    const result = await resolveEmbed(viaProxy(embedPage, env), {
      maxHops: 2,
      timeoutMs: 15_000,
      fetchTimeoutMs: 9_000,
      referer: referer || null,
    });
    if (!result?.video_url) return { status: result?.status || 'no-media', error: result?.status || null };
    return {
      status: 'direct',
      mediaUrl: result.video_url,
      hls: /\.m3u8(?:$|[?#])/i.test(result.video_url),
      label: 'player page',
      signed: /[?&](?:md5|expires|token)=/i.test(result.video_url),
      ...(debug ? { resolver: result.diagnostics } : {}),
    };
  } catch (error) {
    return { status: 'unreachable', error: error?.message || 'resolver failed' };
  }
}

/**
 * One episode page → servers in the shape the player already understands.
 *
 * `proxyBase` is the API origin; when present every resolved manifest is
 * rewritten through /api/stream, which is mandatory here (the URL is signed
 * for this server's IP, not for the visitor's).
 */
export async function episodeAnimeSalt(episodeSlug, { env, proxyBase = '', resolve = true, debug = false } = {}) {
  const parsed = parseEpisodeSlug(episodeSlug);
  if (!parsed) throw new Error(`Not an AnimeSalt episode slug: ${episodeSlug}`);
  const base = animesaltBase(env);
  const url = `${base}/episode/${encodeURIComponent(parsed.slug)}/`;
  const html = await request(url, { env, referer: `${base}/series/${parsed.seriesSlug}/` });

  const embeds = parseCdnEmbeds(html);
  const tracks = parseMultiLangTracks(html);

  const servers = [];
  for (const embed of embeds) {
    const resolved = resolve
      ? await resolveCdnSource(embed, { env, referer: `${base}/`, debug })
      : { status: 'iframe' };
    const streamUrl = resolved.mediaUrl
      ? (proxyBase ? proxyStreamUrl(proxyBase, resolved.mediaUrl, embed.embedUrl, resolved.cookie) : resolved.mediaUrl)
      : null;
    const languages = tracks.map(track => track.language).filter(Boolean);

    // Two ways to play the same embed, because the CDN binds its signature to
    // the caller's IP: the proxy works from this server's address, while the
    // player page lets the visitor's browser mint its own. The player falls
    // through to the second when the first fails.
    servers.push({
      name: embed.host,
      src: embed.embedUrl,
      status: resolved.status,
      playback: streamUrl ? 'stream' : 'iframe',
      streamUrl,
      hls: Boolean(resolved.hls),
      signed: Boolean(resolved.signed),
      languages,
      note: resolved.error || null,
      probe: debug ? resolved.probe || null : undefined,
    });

    if (streamUrl) {
      servers.push({
        name: `${embed.host} · player page`,
        src: embed.embedUrl,
        status: 'iframe',
        playback: 'iframe',
        streamUrl: null,
        hls: false,
        signed: false,
        languages,
        note: 'Resolves its own signed link in your browser',
      });
    }
  }

  // The multi-language player is where the Hindi/Tamil/Telugu tracks live, but
  // its links are shortener-gated: list it, never call it playable.
  if (tracks.length) {
    const openTrack = tracks.some(track => !track.gated);
    servers.push({
      name: 'multi-lang-plyr',
      // Nothing to mount when every track is behind a shortener: leaving `src`
      // set would make the player bar offer a button that cannot play.
      src: openTrack ? `${base}/episode/${encodedSlug(parsed.slug)}/` : null,
      pageUrl: `${base}/episode/${encodedSlug(parsed.slug)}/`,
      status: openTrack ? 'iframe' : 'gated',
      playback: openTrack ? 'iframe' : null,
      streamUrl: null,
      hls: false,
      signed: false,
      languages: tracks.map(track => track.language).filter(Boolean),
      note: tracks.some(track => track.gated)
        ? 'Language tracks sit behind a URL shortener'
        : null,
    });
  }

  return {
    id: parsed.slug,
    seriesSlug: parsed.seriesSlug,
    season: parsed.season,
    episode: parsed.episode,
    url,
    embeds: embeds.length,
    tracks,
    servers,
  };
}

/**
 * The proxy URL for one resolved manifest.
 *
 * `cookie` rides along because the CDN's WAF checks it on the manifest too, not
 * only on getVideo. It is a throwaway session cookie for the CDN itself, and
 * the endpoint is `no-store`, so it is never cached anywhere.
 */
export function proxyStreamUrl(proxyBase, mediaUrl, referer, cookie) {
  let url = `${proxyBase}/api/stream?url=${encodeURIComponent(mediaUrl)}`;
  if (referer) url += `&referer=${encodeURIComponent(referer)}`;
  if (cookie) url += `&cookie=${encodeURIComponent(cookie)}`;
  return url;
}

function encodedSlug(slug) {
  return String(slug).split('/').map(encodeURIComponent).join('/');
}

/**
 * Fetch the stream URL we just handed out — our own /api/stream proxy — and
 * report what came back. This is the only way to prove the whole chain
 * (resolve → sign → proxy → manifest) from inside the deployment, because the
 * signature is bound to this machine's IP.
 */
/** Can this host be framed at all? XFO/CSP decide the iframe fallback. */
export async function probeFraming(url, { timeoutMs = 15_000 } = {}) {
  try {
    const res = await fetch(url, {
      headers: { accept: 'text/html,*/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel?.().catch(() => {});
    const csp = res.headers.get('content-security-policy') || '';
    const xfo = res.headers.get('x-frame-options') || '';
    const ancestors = csp.match(/frame-ancestors([^;]*)/i)?.[1]?.trim() || '';
    const blocked = /deny|sameorigin/i.test(xfo) || (/frame-ancestors/i.test(csp) && !/\*/.test(ancestors));
    return {
      httpStatus: res.status,
      xFrameOptions: xfo || null,
      frameAncestors: ancestors || null,
      frameable: res.ok && !blocked,
    };
  } catch (error) {
    return { frameable: false, error: error?.name || 'fetch failed' };
  }
}

export async function verifyPlayback(server, { timeoutMs = 20_000 } = {}) {
  if (!server?.streamUrl) return { ok: false, error: 'no streamUrl' };
  try {
    const res = await fetch(server.streamUrl, {
      headers: { range: 'bytes=0-2047', accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text().catch(() => '');
    return {
      ok: res.ok && /#EXTM3U/i.test(text),
      httpStatus: res.status,
      contentType: res.headers.get('content-type') || '',
      bytes: text.length,
      firstLine: text.split('\n')[0]?.trim().slice(0, 60) || '',
    };
  } catch (error) {
    return { ok: false, error: error?.name || 'fetch failed' };
  }
}

export function serverStats(servers = []) {
  return {
    total: servers.length,
    playable: servers.filter(server => server.status === 'direct').length,
    gated: servers.filter(server => server.status === 'gated').length,
    unreachable: servers.filter(server => server.status === 'unreachable').length,
  };
}
