// api/search.js
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import { scrapeMediaList, scrapePagination, json, guardMethod } from '../lib/helper.js';

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q');
    const page = Number(searchParams.get('page') || '1');
    if (!query) return json({ success: false, error: 'Search query "q" is required.' }, 400);
    if (!Number.isInteger(page) || page < 1)
      return json({ success: false, error: 'Page must be 1 or greater.' }, 400);

    // The target currently serves the home page for its WordPress-style ?s=
    // query, but keep this standard path so search can work if the source
    // re-enables its native search endpoint.
    const path = page > 1
      ? `/page/${page}/?s=${encodeURIComponent(query)}`
      : `/?s=${encodeURIComponent(query)}`;
    const { html, baseUrl } = await fetchPage(path);
    const results = scrapeMediaList(html);
    const pagination = scrapePagination(html);

    return json({
      success: true,
      data: {
        baseUrl,
        searchQuery: query,
        currentPage: pagination.currentPage,
        totalPages: pagination.totalPages,
        hasResults: results.length > 0,
        results,
        pagination: {
          hasNextPage: pagination.hasNextPage,
          hasPrevPage: pagination.hasPrevPage,
          nextPageUrl: pagination.nextPageUrl,
          currentPage: pagination.currentPage,
          totalPages: pagination.totalPages,
        },
      },
      stats: {
        resultsCount: results.length,
        seriesCount: results.filter(item => item.contentType === 'series').length,
        moviesCount: results.filter(item => item.contentType === 'movie').length,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
