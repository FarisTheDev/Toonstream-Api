// api/scrape.js
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import { extractLinks, scrapeNamedMediaList, extractScheduleObj, json, guardMethod } from '../lib/helper.js';

function parseMenu(html) {
  const data = [];
  const menuMatch = html.match(/<ul\b[^>]*class=["'][^"']*\bmenu\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
  if (!menuMatch) return data;

  const itemRe = /<li\b[^>]*id=["']menu-item-(\d+)["'][^>]*>([\s\S]*?)<\/li>/gi;
  for (const itemMatch of menuMatch[1].matchAll(itemRe)) {
    const [, id, block] = itemMatch;
    const anchor = block.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/i);
    if (!anchor) continue;
    const entry = {
      id,
      title: anchor[2].replace(/<[^>]*>/g, '').trim(),
      url: anchor[1],
      children: [],
    };
    const submenu = block.match(/<ul\b[^>]*class=["'][^"']*sub-menu[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i)?.[1] ?? '';
    for (const sub of submenu.matchAll(/<li\b[^>]*id=["']menu-item-(\d+)["'][^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
      entry.children.push({ id: sub[1], url: sub[2], title: sub[3].replace(/<[^>]*>/g, '').trim() });
    }
    data.push(entry);
  }
  return data;
}

function parseFooter(html) {
  const footerBlock = html.match(/<footer\b[^>]*>[\s\S]*?<\/footer\s*>/i)?.[0] ??
    html.match(/<nav\b[^>]*class=["'][^"']*(?:footer|top)[^"']*["'][^>]*>[\s\S]*?<\/nav\s*>/i)?.[0] ?? '';
  const sourceLinks = footerBlock ? extractLinks(footerBlock) : extractLinks(html);
  const footerNames = /privacy|dmca|contact|credits|terms/i;
  const unique = new Set();
  return sourceLinks.filter(link => {
    if (!footerNames.test(`${link.title} ${link.href}`)) return false;
    if (unique.has(link.href)) return false;
    unique.add(link.href);
    return true;
  }).map((link, index) => ({ id: String(index + 1), title: link.title, url: link.href }));
}

function parseSchedule(html) {
  const schedule = {};
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

  // Current theme: entries live only inside the inline `scheduleObj` JSON
  // literal that hydrates the SCHEDULE / TIMING widget client-side.
  const fromScript = extractScheduleObj(html);
  if (fromScript) {
    for (const day of days) {
      const items = Array.isArray(fromScript[day]) ? fromScript[day] : [];
      schedule[day] = items
        .filter(item => item && typeof item === 'object')
        .map(item => ({
          time: String(item.time ?? '').trim(),
          show: String(item.title ?? item.show ?? '').trim(),
          note: String(item.note ?? '').trim(),
        }))
        .filter(item => item.time || item.show);
    }
    return schedule;
  }

  // Older tab panes.
  const paneRe = /<(?:div|section)\b[^>]*\bid=["'](monday|tuesday|wednesday|thursday|friday|saturday|sunday)["'][^>]*>([\s\S]*?)(?=<(?:div|section)\b[^>]*\bid=["'](?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)["']|<\/div>\s*<\/div>)/gi;
  for (const pane of html.matchAll(paneRe)) {
    const day = pane[1].toLowerCase();
    const items = [];
    const itemRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
    for (const item of pane[2].matchAll(itemRe)) {
      const time = item[1].match(/class=["'][^"']*schedule-time[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1];
      const show = item[1].match(/class=["'][^"']*schedule-description[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1];
      if (time && show) items.push({ time: time.replace(/<[^>]+>/g, '').trim(), show: show.replace(/<[^>]+>/g, '').trim() });
    }
    schedule[day] = items;
  }

  // Newer schedule pages print a heading such as "THURSDAY SCHEDULE" and
  // pair time headings with show-name headings.
  const scheduleHeadingRe = /<h([1-6])\b[^>]*>\s*(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+Schedule\s*<\/h\1\s*>/gi;
  for (const heading of html.matchAll(scheduleHeadingRe)) {
    const day = heading[2].toLowerCase();
    const after = html.slice(heading.index + heading[0].length);
    const nextSection = after.search(/<h[1-3]\b[^>]*>[^<]*(?:schedule|stay updated|latest|random)/i);
    const block = nextSection >= 0 ? after.slice(0, nextSection) : after;
    const headings = [...block.matchAll(/<h[2-5]\b[^>]*>([\s\S]*?)<\/h[2-5]\s*>/gi)]
      .map(match => match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const items = [];
    for (let i = 0; i < headings.length - 1; i += 1) {
      if (/^\d{1,2}:\d{2}(?:\s*[ap]m)?$/i.test(headings[i]))
        items.push({ time: headings[i], show: headings[i + 1].replace(/\s*NEW EPISODE\s*/i, '').trim() });
    }
    if (items.length) schedule[day] = items;
  }

  for (const day of days) if (!schedule[day]) schedule[day] = [];
  return schedule;
}

function mediaSummary(items) {
  return items.map(item => ({
    id: item.id.replace(/^post-/, ''),
    title: item.title,
    rating: Number(item.rating) || 0,
    image: item.image || '',
    url: item.url,
    type: item.contentType === 'series' ? 'series' : item.contentType === 'movie' ? 'movie' : '',
  }));
}

function parseHTML(html) {
  return {
    menu: parseMenu(html),
    footer: parseFooter(html),
    schedule: parseSchedule(html),
    randomSeries: mediaSummary(scrapeNamedMediaList(html, /random\s+series/i)),
    randomMovies: mediaSummary(scrapeNamedMediaList(html, /random\s+movies/i)),
  };
}

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  const { searchParams } = new URL(request.url);
  const section = searchParams.get('section');
  const query = searchParams.get('s') || '';
  try {
    const path = query ? `/s?q=${encodeURIComponent(query)}` : '/home';
    const { html } = await fetchPage(path);
    const data = parseHTML(html);
    if (section) {
      const sectionMap = {
        '1': data.menu, 'menu': data.menu,
        '2': data.footer, 'footer': data.footer,
        '3': data.schedule, 'schedule': data.schedule,
        '4': data.randomSeries, 'randomseries': data.randomSeries, 'random-series': data.randomSeries,
        '5': data.randomMovies, 'randommovies': data.randomMovies, 'random-movies': data.randomMovies,
      };
      const sectionData = sectionMap[section.toLowerCase()];
      if (sectionData !== undefined) return json({ success: true, section, data: sectionData });
      return json({
        success: false,
        error: 'Invalid section',
        availableSections: ['menu (1)', 'footer (2)', 'schedule (3)', 'randomSeries (4)', 'randomMovies (5)'],
      }, 400);
    }
    return json({ success: true, data });
  } catch (error) {
    return json({ success: false, error: error.message }, 500);
  }
}
