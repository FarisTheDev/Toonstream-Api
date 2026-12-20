/**
 * Shared HTML scraping helpers. The upstream site has changed its markup over
 * time, so parsers prefer semantic post/card markers and fall back to a small,
 * dependency-free HTML tree rather than relying on one exact attribute order.
 */

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

const ENTITY_MAP = {
  amp: '&', apos: "'", gt: '>', lt: '<', quot: '"', nbsp: '\u00a0',
  copy: '\u00a9', reg: '\u00ae', ndash: '\u2013', mdash: '\u2014',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
  hellip: '\u2026', bull: '\u2022', trade: '\u2122',
};

/** Decode the entities commonly found in titles and URLs. */
export function decodeHtml(value = '') {
  return String(value).replace(/&(#x[\da-f]+|#\d+|[a-z][\da-z]+);?/gi, (entity, code) => {
    if (code[0] === '#') {
      const hex = code[1]?.toLowerCase() === 'x';
      const number = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(number) || number < 0 || number > 0x10ffff) return entity;
      try { return String.fromCodePoint(number); } catch { return entity; }
    }
    return ENTITY_MAP[code.toLowerCase()] ?? entity;
  });
}

function parseAttributes(openTag) {
  const attrs = Object.create(null);
  const body = openTag
    .replace(/^<\s*\/?\s*[a-z][\w:-]*/i, '')
    .replace(/\/?>\s*$/, '');
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = attrRe.exec(body)) !== null) {
    const key = match[1].toLowerCase();
    attrs[key] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

function parseHtml(html) {
  const root = {
    tag: '#root', attrs: Object.create(null), parent: null, children: [],
    start: 0, openEnd: 0, closeStart: html.length, end: html.length,
  };
  const stack = [root];
  const tagRe = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-z][^>]*>/gi;
  let match;

  while ((match = tagRe.exec(html)) !== null) {
    const token = match[0];
    if (token.startsWith('<!--') || /^<!/i.test(token)) continue;
    const tagMatch = token.match(/^<\s*(\/)?\s*([a-z][\w:-]*)/i);
    if (!tagMatch) continue;

    const closing = Boolean(tagMatch[1]);
    const tag = tagMatch[2].toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag !== tag) continue;
        stack[i].closeStart = match.index;
        stack[i].end = tagRe.lastIndex;
        stack.length = i;
        break;
      }
      continue;
    }

    const parent = stack[stack.length - 1];
    const node = {
      tag,
      attrs: parseAttributes(token),
      parent,
      children: [],
      start: match.index,
      openEnd: tagRe.lastIndex,
      closeStart: tagRe.lastIndex,
      end: tagRe.lastIndex,
    };
    parent.children.push(node);

    // Script/style contents are raw text; do not interpret embedded '<' as tags.
    if (tag === 'script' || tag === 'style') {
      const closingRe = new RegExp(`<\\/${tag}\\s*>`, 'ig');
      closingRe.lastIndex = tagRe.lastIndex;
      const closingMatch = closingRe.exec(html);
      if (closingMatch) {
        node.closeStart = closingMatch.index;
        node.end = closingRe.lastIndex;
        tagRe.lastIndex = closingRe.lastIndex;
      } else {
        node.closeStart = html.length;
        node.end = html.length;
        tagRe.lastIndex = html.length;
      }
      continue;
    }

    if (!VOID_TAGS.has(tag) && !/\/\s*>$/.test(token)) stack.push(node);
  }

  for (let i = 1; i < stack.length; i += 1) {
    stack[i].closeStart = html.length;
    stack[i].end = html.length;
  }
  return root;
}

function descendants(node) {
  const found = [];
  const pending = [...node.children].reverse();
  while (pending.length) {
    const current = pending.pop();
    found.push(current);
    for (let i = current.children.length - 1; i >= 0; i -= 1)
      pending.push(current.children[i]);
  }
  return found;
}

function textContent(html) {
  return decodeHtml(String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
  ).replace(/[\u00a0\s]+/g, ' ').trim();
}

function nodeText(node, html) {
  return textContent(html.slice(node.start, node.end));
}

function nodeHtml(node, html) {
  return html.slice(node.start, node.end);
}

function findNodeById(root, id) {
  return descendants(root).find(node => node.attrs.id === id) ?? null;
}

/** Extract lightweight element records for route-specific parsing. */
export function extractHtmlElements(html, tagName = null, options = {}) {
  const source = String(html ?? '');
  const root = parseHtml(source);
  const wantedTags = !tagName || tagName === '*'
    ? null
    : new Set((Array.isArray(tagName) ? tagName : [tagName]).map(tag => String(tag).toLowerCase()));
  return descendants(root)
    .filter(node => !wantedTags || wantedTags.has(node.tag))
    .map(node => {
      const ancestors = [];
      if (options.includeAncestors) {
        let parent = node.parent;
        while (parent && parent !== root) {
          ancestors.push({
            tag: parent.tag,
            attrs: { ...parent.attrs },
            text: nodeText(parent, source),
            html: nodeHtml(parent, source),
            innerHtml: source.slice(parent.openEnd, parent.closeStart),
          });
          parent = parent.parent;
        }
      }
      return {
        tag: node.tag,
        attrs: { ...node.attrs },
        text: nodeText(node, source),
        html: nodeHtml(node, source),
        innerHtml: source.slice(node.openEnd, node.closeStart),
        start: node.start,
        ancestors,
      };
    });
}

/** Protocol-relative fix + TMDB width normalisation. */
export function normalizeImage(url) {
  if (!url) return null;
  const value = String(url).trim();
  const absolute = value.startsWith('//') ? `https:${value}` : value;
  // Collapse accidental '//' inside the path (e.g. '/w780//x0…') without
  // touching the 'https://' scheme.
  return absolute.replace(/([^:])\/{2,}/g, '$1/').replace(/\/w\d+\//g, '/w500/');
}

/**
 * Extract linked taxonomy terms (genres/tags/cast/directors) from a block
 * whose class/id matches `kind`. Tolerant of attribute order and markup
 * variants; ignores punctuation-only labels such as bare "," separators.
 */
export function extractTermLinks(html, kind) {
  const pattern = kind === 'categories'
    ? /(?:^|\s)(?:genres?|categories?|category-list|terms)(?:\s|$)/i
    : kind === 'tags'
      ? /(?:^|\s)(?:tags?|tag-list)(?:\s|$)/i
      : kind === 'directors'
        ? /(?:^|\s)(?:directors?|director-list)(?:\s|$)/i
        : /(?:^|\s)(?:cast|cast-lst|loadactor|actors?)(?:\s|$)/i;
  const candidates = extractHtmlElements(html, ['span', 'div', 'ul', 'li', 'p', 'section'])
    .filter(element => pattern.test(`${element.attrs.class || ''} ${element.attrs.id || ''}`))
    .map(element => ({ html: element.html, links: extractLinks(element.html).filter(link => link.title) }))
    .filter(candidate => candidate.links.length)
    .sort((left, right) => left.html.length - right.html.length);
  const seen = new Set();
  return (candidates[0]?.links ?? [])
    .map(link => ({ name: link.title.replace(/\s+/g, ' ').trim(), url: link.href }))
    .filter(link => link.name && !/^[\s,·|.&-]+$/.test(link.name))
    .filter(link => !seen.has(link.name) && (seen.add(link.name), true));
}

/**
 * Clean and absolutise a URL scraped from markup.
 *
 * Handles the three things that break players when raw srcs are passed around:
 * HTML entities (&#038; / &amp;), JS string escapes (https:\/\/… , \u0026),
 * and relative / protocol-relative paths (resolved against `base`).
 * Returns '' for empty or unusable (javascript:, data:, #-anchor) values.
 */
export function absolutizeUrl(raw, base = '') {
  const value = String(raw ?? '')
    .trim()
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/&#x26;|&#0*38;/gi, '&')
    .replace(/&#x3D;|&#0*61;/gi, '=')
    .replace(/&amp;/gi, '&');
  if (!value || value.startsWith('#') || /^(?:javascript|data|mailto|about|blob|tel):/i.test(value)) return '';
  try {
    return new URL(value, base || undefined).toString();
  } catch {
    return '';
  }
}

/** Extract structured metadata from a WordPress post class string. */
export function extractMetadata(classList = '') {
  const classes = String(classList);
  const pick = (re) => [...classes.matchAll(re)].map(match => match[1].replace(/[-_]/g, ' '));
  const contentType =
    /(?:^|\s)type-series(?:\s|$)/i.test(classes) ? 'series' :
    /(?:^|\s)type-movies?(?:\s|$)/i.test(classes) ? 'movie' :
    /(?:^|\s)type-post(?:\s|$)/i.test(classes) ? 'post' : null;
  const year = classes.match(/(?:^|\s)annee-(\d+)(?:\s|$)/i);
  return {
    categories: pick(/(?:^|\s)category-([\w-]+)/gi),
    tags:       pick(/(?:^|\s)tag-([\w-]+)/gi),
    cast:       pick(/(?:^|\s)cast(?:_tv)?-([\w-]+)/gi).slice(0, 10),
    directors:  pick(/(?:^|\s)directors?(?:_tv)?-([\w-]+)/gi),
    countries:  pick(/(?:^|\s)country-([\w-]+)/gi),
    year:       year ? year[1] : null,
    contentType,
  };
}

function openTags(markup, tagName) {
  const results = [];
  const re = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  let match;
  while ((match = re.exec(markup)) !== null) {
    results.push({
      tag: match[0],
      attrs: parseAttributes(match[0]),
      index: match.index,
      end: re.lastIndex,
    });
  }
  return results;
}

function firstImage(markup) {
  const images = openTags(markup, 'img');
  for (const image of images) {
    const attrs = image.attrs;
    const srcset = attrs['data-srcset'] || attrs.srcset || '';
    const srcsetUrl = srcset.split(',')[0]?.trim().split(/\s+/)[0];
    const src = attrs['data-lazy-src'] || attrs['data-src'] || attrs['data-original'] ||
      attrs.src || srcsetUrl || '';
    if (src && !/^data:image\//i.test(src)) {
      return { src, alt: attrs.alt || attrs.title || '' };
    }
  }
  const background = markup.match(/background-image\s*:\s*url\(["']?([^"')]+)["']?\)/i)?.[1];
  return background ? { src: background, alt: '' } : { src: '', alt: '' };
}

function allClassNames(markup) {
  return [...markup.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
    .map(match => match[1] ?? match[2] ?? match[3] ?? '')
    .join(' ');
}

function slugFromUrl(url = '') {
  const path = String(url).split(/[?#]/, 1)[0].replace(/\/+$/, '');
  return decodeHtml(path.slice(path.lastIndexOf('/') + 1));
}

/** Parse a media card without depending on exact attribute order or casing. */
export function parseMediaItem(postId, classList, content) {
  const headings = [...content.matchAll(/<(h[1-6])\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)]
    .map(match => ({
      tag: match[1].toLowerCase(),
      attrs: parseAttributes(`<${match[1]} ${match[2]}>`),
      value: textContent(match[3]),
    }))
    .filter(item => item.value);
  const heading = headings.find(item => /(?:^|\s)entry-title(?:\s|$)/i.test(item.attrs.class || '')) ||
    headings.find(item => item.tag === 'h2' || item.tag === 'h3') || headings[0];
  const image = firstImage(content);

  const anchors = [...content.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi)].map(match => ({
    attrs: parseAttributes(match[0].slice(0, match[0].indexOf('>') + 1)),
    text: textContent(match[1]),
  })).filter(anchor => {
    const href = anchor.attrs.href || '';
    return href && !/^\s*(?:#|javascript:|mailto:)/i.test(href);
  });
  const urlAnchor = anchors.find(anchor => /(?:^|\s)lnk-blk(?:\s|$)/i.test(anchor.attrs.class || '')) ||
    anchors.find(anchor => /\/(?:series|movies|episode)\//i.test(anchor.attrs.href || '')) ||
    anchors.find(anchor => /^view\s+(?:series|serie|movie)/i.test(anchor.text)) ||
    anchors[0];

  const ratingStart = content.search(/(?:TMDB|IMDb)\b/i);
  const ratingContext = ratingStart >= 0
    ? textContent(content.slice(ratingStart, ratingStart + 260)).replace(/^(?:TMDB|IMDb)\b/i, '').trim()
    : '';
  const rating = ratingContext.match(/^(\d+(?:\.\d+)?)(?![\w])/i)?.[1] ?? null;
  const classNames = `${classList || ''} ${allClassNames(content)}`.trim();
  const lowerContent = textContent(content).toLowerCase();
  let contentType = extractMetadata(classNames).contentType;
  if (!contentType) {
    if (/\bview\s+(?:serie|series)\b/i.test(lowerContent) || /\/series\//i.test(urlAnchor?.attrs.href || '')) contentType = 'series';
    else if (/\bview\s+movie\b/i.test(lowerContent) || /\/movies\//i.test(urlAnchor?.attrs.href || '')) contentType = 'movie';
  }

  const rawId = String(postId || '').match(/(?:post-)?(\d+)/)?.[1] ||
    content.match(/\bid\s*=\s*["']post-(\d+)["']/i)?.[1] || '';
  const slug = slugFromUrl(urlAnchor?.attrs.href || '');
  // Fall back to anchor text ("View Serie"-style CTAs are ignored) so compact
  // result rows without headings or image alts still produce a usable title.
  const anchorTitle = anchors
    .map(anchor => anchor.text.trim())
    .find(text => text && !/^(?:view|watch|details?|read\s+more|stream|download)\b/i.test(text)) ?? '';
  const title = heading?.value || image.alt || urlAnchor?.attrs.title ||
    urlAnchor?.attrs['aria-label'] || anchorTitle || '';
  return {
    id:       rawId ? `post-${rawId}` : slug,
    title:    title.trim(),
    image:    normalizeImage(image.src),
    imageAlt: image.alt,
    rating,
    url:      urlAnchor ? decodeHtml(urlAnchor.attrs.href) : '',
    ...extractMetadata(classNames),
    contentType: contentType || extractMetadata(classNames).contentType,
  };
}

function cardCandidate(node, html) {
  const markup = nodeHtml(node, html);
  const item = parseMediaItem(node.attrs.id || '', node.attrs.class || '', markup);
  if (!item.title || !item.url || /^image\s+\d+$/i.test(item.title)) return false;
  if (/^view\s+(?:serie|series|movie|episode)s?\b/i.test(item.title)) return false;
  // Image-less rows still count when they link to a concrete title page —
  // compact search results often have no poster.
  if (!item.image) return /\/(?:series|movies|episode)\/[^/?#]+/i.test(item.url);
  return true;
}

function leafNodes(nodes) {
  const set = new Set(nodes);
  return nodes.filter(node => {
    const pending = [...node.children];
    while (pending.length) {
      const child = pending.pop();
      if (set.has(child)) return false;
      pending.push(...child.children);
    }
    return true;
  });
}

function mediaCardNodes(root, html) {
  const nodes = descendants(root);
  const articleCards = nodes.filter(node => node.tag === 'article' && cardCandidate(node, html));
  if (articleCards.length) return leafNodes(articleCards);

  const listCards = nodes.filter(node => node.tag === 'li' && cardCandidate(node, html));
  if (listCards.length) return leafNodes(listCards);

  const divCards = nodes.filter(node => node.tag === 'div' && cardCandidate(node, html));
  if (divCards.length) return leafNodes(divCards);
  return [];
}

// Sidebar/auxiliary containers are demoted so a big "Random Series" widget
// never outbids the actual results list on a page.
const SIDEBAR_CLASSES = /(?:widget|sidebar|aside|random|menu|nav|footer|breadcrumb|pagination)/i;
const MAIN_CLASSES = /(?:^|[\s-])(?:results?|search|catalog|content|main)(?:[\s-]|$)/i;

function groupScore(nodes, root) {
  let score = nodes.length;
  let ancestor = nodes[0]?.parent;
  while (ancestor && ancestor !== root && ancestor.tag !== '#root') {
    const marks = `${ancestor.attrs.class || ''} ${ancestor.attrs.id || ''}`;
    if (ancestor.tag === 'aside' || SIDEBAR_CLASSES.test(marks)) score -= 1000;
    if (ancestor.tag === 'main' || MAIN_CLASSES.test(marks)) score += 500;
    ancestor = ancestor.parent;
  }
  return score;
}

function bestMediaGroup(root, html) {
  const cards = mediaCardNodes(root, html);
  if (cards.length < 2) return cards;

  const byList = new Map();
  for (const card of cards) {
    let ancestor = card.parent;
    while (ancestor && ancestor !== root && ancestor.tag !== 'ul') ancestor = ancestor.parent;
    if (ancestor?.tag === 'ul') {
      if (!byList.has(ancestor)) byList.set(ancestor, []);
      byList.get(ancestor).push(card);
    }
  }
  if (byList.size) {
    const groups = [...byList.values()].sort((a, b) => groupScore(b, root) - groupScore(a, root));
    return groups[0];
  }

  const semanticClasses = /(?:post-lst|grid|results|catalog|items|media-list|movies|series|episodes)/i;
  const byContainer = new Map();
  for (const card of cards) {
    let ancestor = card.parent;
    while (ancestor && ancestor !== root &&
      !(ancestor.tag === 'div' && semanticClasses.test(ancestor.attrs.class || ''))) {
      ancestor = ancestor.parent;
    }
    if (ancestor?.tag === 'div') {
      if (!byContainer.has(ancestor)) byContainer.set(ancestor, []);
      byContainer.get(ancestor).push(card);
    }
  }
  if (byContainer.size) {
    const groups = [...byContainer.values()].sort((a, b) => groupScore(b, root) - groupScore(a, root));
    return groups[0];
  }

  const byParent = new Map();
  for (const card of cards) {
    if (!byParent.has(card.parent)) byParent.set(card.parent, []);
    byParent.get(card.parent).push(card);
  }
  const groups = [...byParent.values()].sort((a, b) => groupScore(b, root) - groupScore(a, root));
  return groups[0]?.length > 1 ? groups[0] : cards;
}

function itemsFromNodes(nodes, html) {
  const items = [];
  const seen = new Set();
  for (const node of nodes) {
    let ancestor = node;
    let postId = node.attrs.id || '';
    let classes = node.attrs.class || '';
    while (ancestor) {
      if (!postId && /^post-\d+$/.test(ancestor.attrs.id || '')) postId = ancestor.attrs.id;
      if (ancestor.attrs.class) classes += ` ${ancestor.attrs.class}`;
      ancestor = ancestor.parent;
    }
    const item = parseMediaItem(postId, classes, nodeHtml(node, html));
    const key = item.url || `${item.title}|${item.image}`;
    if (!item.title || !item.url || seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items;
}

/**
 * Scrape the largest media-card group on a page, or a specific widget by ID.
 * Passing an unknown widget ID returns an empty list rather than unrelated cards.
 */
export function scrapeMediaList(html, containerId = null) {
  const root = parseHtml(html);
  const scope = containerId ? findNodeById(root, containerId) : root;
  if (!scope) return [];
  return itemsFromNodes(bestMediaGroup(scope, html), html);
}

/** Backward-compatible name for widget lists. */
export function scrapePostList(html, containerId) {
  return scrapeMediaList(html, containerId);
}

/** Scrape a list associated with a visible section heading, such as Latest Series. */
export function scrapeNamedMediaList(html, headingPattern) {
  const root = parseHtml(html);
  const headings = descendants(root).filter(node => /^h[1-6]$/.test(node.tag));
  const matchHeading = headings.find(node => {
    const text = nodeText(node, html).toLowerCase().replace(/\s+/g, ' ').trim();
    if (headingPattern instanceof RegExp) {
      headingPattern.lastIndex = 0;
      return headingPattern.test(text);
    }
    return text.includes(String(headingPattern).toLowerCase());
  });
  if (!matchHeading) return [];

  // Prefer the markup immediately following the requested section heading and
  // stop at the next known home-page section. This prevents a broad home
  // wrapper from mixing Latest Series with Random Series or Latest Movies.
  const sectionHeading = /^(?:latest\s+episodes?|latest\s+series|latest\s+movies|random\s+series|random\s+movies)$/i;
  const followingSection = headings.find(node => {
    if (node.start <= matchHeading.end) return false;
    const text = nodeText(node, html).toLowerCase().replace(/\s+/g, ' ').trim();
    return sectionHeading.test(text);
  });
  const sectionHtml = html.slice(matchHeading.end, followingSection?.start ?? html.length);
  const sectionItems = scrapeMediaList(sectionHtml);
  if (sectionItems.length) return sectionItems;

  let scope = matchHeading.parent;
  while (scope && scope !== root) {
    const nodes = bestMediaGroup(scope, html);
    if (nodes.length) return itemsFromNodes(nodes, html);
    scope = scope.parent;
  }
  return [];
}

/** Extract anchor metadata for navigation/menu/footer parsing. */
export function extractLinks(html) {
  const links = [];
  for (const match of html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    const attrs = parseAttributes(match[0].slice(0, match[0].indexOf('>') + 1));
    const href = attrs.href ? decodeHtml(attrs.href) : '';
    const title = textContent(match[1]) || attrs.title || attrs['aria-label'] || '';
    if (href && !/^\s*(?:#|javascript:)/i.test(href)) links.push({ href, title: title.trim(), className: attrs.class || '', id: attrs.id || '' });
  }
  return links;
}

/**
 * Extract the weekly schedule payload the current theme embeds as an inline
 * script (`const scheduleObj = {…};`) on /home. The visible widget renders
 * client-side from this literal, so the HTML DOM contains no schedule entries
 * at all — only the JSON inside the <script> tag.
 *
 * Returns the parsed object (e.g. `{ monday: [{ time, title, note }] }`) or
 * null when the script/JSON is missing or malformed.
 */
export function extractScheduleObj(html = '') {
  const anchor = /\bscheduleObj\s*=(?!=)/.exec(html);
  if (!anchor) return null;
  const start = html.indexOf('{', anchor.index + anchor[0].length);
  if (start < 0) return null;

  // Walk the literal with string awareness so braces or quotes inside titles
  // (e.g. "Devils' Crest", escaped quotes) don't truncate the slice.
  let depth = 0;
  let inString = false;
  let quote = '';
  let escaped = false;
  for (let i = start; i < html.length; i += 1) {
    const char = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) inString = false;
      continue;
    }
    if (char === '"' || char === "'") {
      inString = true;
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(html.slice(start, i + 1));
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Scrape the standard pagination block, including common WordPress variants. */
export function scrapePagination(html) {
  const out = {
    currentPage: 1, totalPages: 1,
    hasNextPage: false, hasPrevPage: false,
    nextPageUrl: null, prevPageUrl: null,
    pages: [],
  };
  const links = extractLinks(html);
  for (const link of links) {
    const label = link.title.trim();
    const className = link.className.toLowerCase();
    const pageNumber = Number(label) || Number(link.href.match(/\/page\/(\d+)/i)?.[1]) || 0;
    if (pageNumber && (className.includes('page-link') || className.includes('page-numbers') || /\/page\/\d+\/?(?:[?#]|$)/i.test(link.href))) {
      const current = /current|active/i.test(className);
      if (!out.pages.some(page => page.page === pageNumber)) out.pages.push({ page: pageNumber, url: link.href, current });
      if (current) out.currentPage = pageNumber;
    }
    if (/^(?:next|next »|»|older posts)$/i.test(label) || /(?:^|\s)next(?:\s|$)/i.test(className)) {
      out.hasNextPage = true;
      out.nextPageUrl = link.href;
    }
    if (/^(?:prev|previous|«|newer posts)$/i.test(label) || /(?:^|\s)(?:prev|previous)(?:\s|$)/i.test(className)) {
      out.hasPrevPage = true;
      out.prevPageUrl = link.href;
    }
  }
  if (out.pages.length) {
    out.pages.sort((a, b) => a.page - b.page);
    out.totalPages = Math.max(...out.pages.map(page => page.page));
    if (!out.pages.some(page => page.current)) {
      const currentLink = links.find(link => /(?:^|\s)(?:current|active)(?:\s|$)/i.test(link.className));
      const currentPage = Number(currentLink?.title);
      if (currentPage) out.currentPage = currentPage;
    }
  }
  return out;
}

/** Standard JSON response with CORS + Cache headers. */
export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': status === 200
        ? 'public, s-maxage=300, stale-while-revalidate=600'
        : 'no-store',
    },
  });
}

/** Handle OPTIONS pre-flight + non-GET guard. Returns a Response or null. */
export function guardMethod(request) {
  // Echo whatever headers the client asks to send — a fixed allow-list makes
  // preflights fail for consumers using auth/custom headers.
  const requestedHeaders = request.headers.get('access-control-request-headers');
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
    'Access-Control-Allow-Headers': requestedHeaders || '*',
    'Access-Control-Max-Age': '86400',
  };
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ success: false, error: 'Method not allowed. Use GET.' }, 405);
  }
  return null;
}
