// api/movies.js
export const config = { runtime: 'edge' };

import { fetchPage, getBaseUrl } from '../lib/scrape.js';
import {
  absolutizeUrl,
  extractHtmlElements,
  extractTermLinks,
  normalizeImage,
  json,
  guardMethod,
} from '../lib/helper.js';

function scrapeMovieDetails(html) {
  const m  = (re) => html.match(re)?.[1] ?? null;
  const ms = (re) => html.match(re)?.[1] ?? '';

  // Title: attribute-order-insensitive entry-title heading → h1 → <title>.
  const headings = extractHtmlElements(html, ['h1', 'h2']);
  const titleEl = headings.find(node => /(?:^|\s)entry-title(?:\s|$)/i.test(node.attrs.class || ''))
    || headings.find(node => node.tag === 'h1' && node.text.trim());
  const docTitle = (m(/<title[^>]*>([\s\S]*?)<\/title>/i) ?? '')
    .replace(/\s*[|–—-]\s*(?:tooniboy|toonstream).*$/i, '').trim();
  const title = (titleEl?.text || '').replace(/\s+/g, ' ').trim() || docTitle;

  const linkList = (block) => [...String(block).matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
    .map(lm => ({ name: lm[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(), url: lm[1] }))
    .filter(link => link.name && !/^[\s,·|.&-]+$/.test(link.name));

  const genresBlock   = m(/<span[^>]*class="[^"]*genres[^"]*"[^>]*>([\s\S]*?)<\/span>/s) ?? '';
  const tagsBlock     = m(/<span[^>]*class="[^"]*tag[^"]*"[^>]*>([\s\S]*?)<\/span>/s) ?? '';
  const castListBlock = m(/<ul[^>]*class="[^"]*cast-lst[^"]*"[^>]*>([\s\S]*?)<\/ul>/) ?? '';

  const roleLinks = (role) => {
    for (const li of castListBlock.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)) {
      const block = li[1];
      const label = block.match(/<span[^>]*>([\s\S]*?)<\/span>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() ?? '';
      if (new RegExp(`^${role}\\b`, 'i').test(label)) return linkList(block);
    }
    return [];
  };

  // Taxonomy extraction is tree-tolerant via extractTermLinks, with the
  // classic block regexes kept as a first pass for shape stability.
  let genres    = linkList(genresBlock);
  let tags      = linkList(tagsBlock);
  let directors = roleLinks('Director');
  let cast      = roleLinks('Cast');
  if (!genres.length)    genres    = extractTermLinks(html, 'categories');
  if (!tags.length)      tags      = extractTermLinks(html, 'tags');
  if (!directors.length) directors = extractTermLinks(html, 'directors');
  if (!cast.length)      cast      = extractTermLinks(html, 'cast');

  // Description paragraphs (whitespace-normalised).
  const descBlock = m(/<div[^>]*class="[^"]*description[^"]*"[^>]*>([\s\S]*?)<\/div>/) ?? '';
  let description = '', language = '', quality = '', runningTime = '';
  const additionalInfo = [];
  for (const p of [...descBlock.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gs)]) {
    const text = p[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (text.startsWith('Language:'))     { language     = text.replace('Language:', '').trim();     additionalInfo.push(text); }
    else if (text.startsWith('Quality:')) { quality      = text.replace('Quality:', '').trim();      additionalInfo.push(text); }
    else if (text.startsWith('Running time:')) { runningTime = text.replace('Running time:', '').trim(); additionalInfo.push(text); }
    else if (!description) description = text;
  }
  // The synopsis often lives only in the page meta.
  if (!description) {
    description = (m(/<meta[^>]+(?:name|property)="(?:og:)?description"[^>]+content="([^"]*)"/i)
      || m(/<meta[^>]+content="([^"]*)"[^>]+(?:name|property)="(?:og:)?description"/i)
      || '').replace(/\s+/g, ' ').trim();
  }

  // Rating scoped to the page's own vote badge, then legacy block regex.
  const voteEl = extractHtmlElements(html, ['span', 'div'])
    .find(node => /(?:^|\s)(?:vote|rating|score)(?:\s|$)/i.test(`${node.attrs.class || ''} ${node.attrs.id || ''}`));
  const voteText = voteEl?.text || '';
  const rating = voteText.match(/(?:TMDB|IMDb)\s*([\d.]+)/i)?.[1]
    || voteText.match(/([\d.]+)\s*(?:TMDB|IMDb)/i)?.[1]
    || ms(/<span[^>]*class="[^"]*vote[^"]*"[^>]*>[\s\S]*?<span[^>]*class="[^"]*num[^"]*"[^>]*>([\d.]+)<\/span>/);

  return {
    title,
    posterImage: normalizeImage(m(/<div[^>]*class="[^"]*post-thumbnail[^"]*"[^>]*>[\s\S]*?<img[^>]+src="([^"]+)"/)),
    posterAlt:   m(/<div[^>]*class="[^"]*post-thumbnail[^"]*"[^>]*>[\s\S]*?<img[^>]+alt="([^"]+)"/) ?? '',
    backdrop: {
      header: normalizeImage(m(/<div[^>]*class="[^"]*bghd[^"]*"[^>]*>[\s\S]*?<img[^>]+src="([^"]+)"/)),
      footer: normalizeImage(m(/<div[^>]*class="[^"]*bgft[^"]*"[^>]*>[\s\S]*?<img[^>]+src="([^"]+)"/)),
    },
    genres, tags,
    duration:    ms(/<span[^>]*class="[^"]*duration[^"]*"[^>]*>([\s\S]*?)<\/span>/).replace(/<[^>]+>/g, '').trim(),
    year:        ms(/<span[^>]*class="[^"]*year[^"]*"[^>]*>(\d{4})/),
    description, language, quality, runningTime, additionalInfo,
    directors, cast,
    rating,
    ratingSource: 'TMDB',
  };
}

function scrapeVideoOptions(html, apiBase, pageUrl = '') {
  // Attribute-order-insensitive: the live markup puts class before tab/href
  // in some elements and after in others, which the old positional regexes
  // could not both match (hence empty language/server lists).
  const isActive = (classAttr = '') => /\b(?:on|active)\b/i.test(classAttr);
  const classOf = (attrs) => attrs.match(/\bclass\s*=\s*["']([^"']*)["']/i)?.[1] ?? '';

  const languages = [...html.matchAll(/<span\b([^>]*)>([\s\S]*?)<\/span>/gi)].flatMap(match => {
    const tabId = match[1].match(/\btab\s*=\s*["']?(ln\d+)["']?/i)?.[1];
    if (!tabId) return [];
    return [{
      language: match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
      tabId,
      active: isActive(classOf(match[1])),
    }];
  });

  const divs = extractHtmlElements(html, 'div');
  const servers = languages.map(language => {
    const section = divs.find(node => node.attrs.id === language.tabId);
    const sectionHtml = section?.html ?? '';
    const items = [...sectionHtml.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].flatMap(anchor => {
      const targetId = anchor[1].match(/\bhref\s*=\s*["']#(options-\d+)["']/i)?.[1];
      if (!targetId) return [];
      const text = anchor[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const number = text.match(/(?:server|sever)\s*(\d+)/i)?.[1] || targetId.match(/options-(\d+)/i)?.[1] || '';
      const name = (anchor[2].match(/<span[^>]*class="[^"]*\bserver\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? text)
        .replace(/(?:server|sever)\s*\d*/ig, '')
        .replace(/-Hindi-Eng-Jap|-Hindi-Eng/g, '')
        .replace(/\s+/g, ' ').trim();
      return [{
        serverNumber: String(number),
        serverName: name,
        targetId,
        active: isActive(classOf(anchor[1])),
      }];
    });
    return {
      languageId: language.tabId,
      active: isActive(section?.attrs.class ?? ''),
      servers: items,
    };
  });

  const iframes = divs
    .filter(node => /^options-\d+$/i.test(node.attrs.id || ''))
    .map(node => {
      const tag = node.html.match(/<iframe\b[^>]*>/i)?.[0] ?? '';
      const attr = tag.match(/\b(?:src|data-src|data-lazy-src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const raw = attr?.[1] ?? attr?.[2] ?? attr?.[3] ?? '';
      // Clean entities and resolve relative URLs before wrapping in /api/embed —
      // raw values here are what used to make players refuse the stream. Frames
      // whose src cannot be resolved are dropped rather than leaking relative
      // URLs to consumers.
      const cleaned = absolutizeUrl(raw, pageUrl);
      if (!cleaned) return null;
      return {
        optionId:    node.attrs.id,
        active:      isActive(node.attrs.class || ''),
        originalSrc: cleaned,
        src:         `${apiBase}/api/embed?url=${encodeURIComponent(cleaned)}`,
      };
    })
    .filter(Boolean);

  return { languages, servers, iframes };
}

function scrapeComments(html) {
  return [...html.matchAll(
    /<li[^>]+id="(comment-\d+)"[^>]*>[\s\S]*?<article[^>]*>([\s\S]*?)<\/article>/g
  )].map(m => {
    const c = m[2];
    return {
      id:          m[1],
      author:      c.match(/<b[^>]*class="[^"]*fn[^"]*"[^>]*>(.*?)<\/b>/)?.[1]?.trim() ?? '',
      avatar:      c.match(/<img[^>]+src='([^']+)'/)?.[1] ?? '',
      date:        c.match(/<time[^>]+datetime="([^"]+)"/)?.[1] ?? '',
      dateText:    c.match(/<time[^>]+datetime="[^"]+"[^>]*>(.*?)<\/time>/)?.[1]?.trim() ?? '',
      content:     c.match(/<div[^>]*class="[^"]*comment-content[^"]*"[^>]*>[\s\S]*?<p[^>]*>(.*?)<\/p>/)?.[1]?.trim() ?? '',
      url:         c.match(/<a[^>]+href="([^"#]+#comment-\d+)"/)?.[1] ?? '',
    };
  });
}

function scrapeRelatedMovies(html) {
  const block = html.match(
    /<section[^>]*class="[^"]*section episodes[^"]*"[^>]*>[\s\S]*?<h3[^>]*>Related movies<\/h3>[\s\S]*?<div[^>]*class="[^"]*owl-carousel[^"]*"[^>]*>([\s\S]*?)<\/div>/
  )?.[1];
  if (!block) return [];
  return [...block.matchAll(/<article[^>]*class="[^"]*post dfx fcl movies[^"]*"[^>]*>([\s\S]*?)<\/article>/g)].map(a => {
    const c = a[1];
    return {
      title:    c.match(/<h2[^>]*class="[^"]*entry-title[^"]*"[^>]*>(.*?)<\/h2>/)?.[1]?.replace(/&#038;/g,'&').trim() ?? '',
      image:    normalizeImage(c.match(/<img[^>]+src="([^"]+)"/)?.[1]),
      imageAlt: c.match(/<img[^>]+alt="([^"]+)"/)?.[1] ?? '',
      url:      c.match(/<a[^>]+href="([^"]+)"[^>]*class="lnk-blk"/)?.[1] ?? '',
      rating:   c.match(/<span[^>]*class="[^"]*vote[^"]*"[^>]*>[\s\S]*?<span>TMDB<\/span>\s*([\d.]+)/)?.[1] ?? '',
    };
  });
}

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const url  = new URL(request.url);
    const path = url.searchParams.get('path');
    if (!path) return json({ success: false, error: 'Parameter "path" is required.' }, 400);

    const { html, baseUrl } = await fetchPage(`/movies/${path}/`);
    const apiBase    = `${url.protocol}//${url.host}`;
    const pageUrl    = `${baseUrl}/movies/${path}/`;
    const postId     = html.match(/postid-(\d+)/)?.[1] ?? null;
    const details    = scrapeMovieDetails(html);
    const video      = scrapeVideoOptions(html, apiBase, pageUrl);
    const comments   = scrapeComments(html);
    const related    = scrapeRelatedMovies(html);

    return json({
      success: true,
      data: {
        baseUrl,
        movieUrl:      `${baseUrl}/movies/${path}/`,
        moviePath:     path,
        postId,
        scrapedAt:     new Date().toISOString(),
        movieDetails:  details,
        videoOptions:  video,
        comments,
        relatedMovies: related,
      },
      stats: {
        hasMovieDetails:   true,
        hasBackdrop:       !!(details.backdrop.header || details.backdrop.footer),
        videoOptionsCount: video.iframes.length,
        commentsCount:     comments.length,
        relatedMoviesCount: related.length,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
