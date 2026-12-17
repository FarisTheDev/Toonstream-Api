// api/letter.js
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import { scrapeMediaList, scrapePagination, extractLinks, json, guardMethod } from '../lib/helper.js';

function scrapeAlphabetNav(html) {
  return extractLinks(html).flatMap(link => {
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

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const { searchParams } = new URL(request.url);
    const letter = searchParams.get('letter');
    const page = searchParams.get('page') || '1';
    if (!letter) return json({ success: false, error: 'Parameter "letter" is required.' }, 400);
    if (!/^(?:[a-z]|0-9)$/i.test(letter))
      return json({ success: false, error: 'Letter must be A-Z or 0-9.' }, 400);
    if (!/^\d+$/.test(page) || Number(page) < 1)
      return json({ success: false, error: 'Page must be 1 or greater.' }, 400);

    const normalizedLetter = letter.toLowerCase() === '0-9' ? '0-9' : letter.toUpperCase();
    const path = Number(page) > 1
      ? `/letter/${normalizedLetter}/page/${page}/`
      : `/letter/${normalizedLetter}/`;
    const { html, baseUrl } = await fetchPage(path);

    const results = scrapeMediaList(html);
    const alphabetNav = scrapeAlphabetNav(html);
    const pagination = scrapePagination(html);

    return json({
      success: true,
      data: {
        baseUrl,
        letter: normalizedLetter,
        currentPage: pagination.currentPage,
        totalPages: pagination.totalPages,
        alphabetNav,
        results,
        pagination: {
          hasNextPage: pagination.hasNextPage,
          hasPrevPage: pagination.hasPrevPage,
          nextPageUrl: pagination.nextPageUrl,
          prevPageUrl: pagination.prevPageUrl,
          currentPage: pagination.currentPage,
          totalPages: pagination.totalPages,
          pages: pagination.pages,
        },
      },
      stats: {
        resultsCount: results.length,
        seriesCount: results.filter(item => item.contentType === 'series').length,
        moviesCount: results.filter(item => item.contentType === 'movie').length,
        alphabetNavCount: alphabetNav.length,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
