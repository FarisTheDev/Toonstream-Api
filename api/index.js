// api/index.js — site root info
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import { decodeHtml, extractLinks, json, guardMethod } from '../lib/helper.js';

function clean(value) {
  return value
    ? decodeHtml(String(value).replace(/<[^>]*>/g, ' ')).replace(/[\u00a0\s]+/g, ' ').trim()
    : null;
}

function attribute(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return decodeHtml(match?.[1] ?? match?.[2] ?? match?.[3] ?? '');
}

function extractMeta(html) {
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '';
  let description = '';
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    if (/^(?:description|og:description)$/i.test(attribute(tag, 'name') || attribute(tag, 'property'))) {
      description = attribute(tag, 'content');
      if (description) break;
    }
  }
  return { title: clean(title), description: clean(description) };
}

function extractHomepageArticle(html) {
  const strictArticle = html.match(/<div\b[^>]*id=["']home-article["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)?.[1];
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1];
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i)?.[1];
  const candidates = [strictArticle, article, main, html].filter(Boolean);
  const content = candidates.sort((left, right) => {
    const score = value => (value.match(/<p\b/gi)?.length || 0) + 2 * (value.match(/<h2\b/gi)?.length || 0);
    return score(right) - score(left);
  })[0] || html;
  const headings = [...content.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2\s*>/gi)];
  const firstHeading = headings[0]?.index ?? content.length;
  const intro = [...content.slice(0, firstHeading).matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)]
    .map(match => clean(match[1]))
    .filter(Boolean)
    .slice(0, 3);

  const sections = headings.map((heading, index) => {
    const start = heading.index + heading[0].length;
    const end = headings[index + 1]?.index ?? content.length;
    const paragraph = content.slice(start, end).match(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/i)?.[1] ?? '';
    const title = clean(heading[1]);
    const body = clean(paragraph);
    return title && body ? { heading: title, content: body } : null;
  }).filter(Boolean);

  return intro.length || sections.length ? { intro, sections } : null;
}

function extractSuggestions(html) {
  return extractLinks(html)
    .filter(link => /(?:^|\s)(?:item|suggestion)(?:\s|$)/i.test(link.className) && link.title)
    .map(link => ({ title: link.title, url: link.href }));
}

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const { html } = await fetchPage('/');
    return json({
      success: true,
      site: extractMeta(html),
      homepage: extractHomepageArticle(html),
      suggestions: extractSuggestions(html),
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
