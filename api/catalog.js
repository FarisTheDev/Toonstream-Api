// api/catalog.js
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import { scrapeMediaList, scrapePagination, json, guardMethod } from '../lib/helper.js';

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type') || 'series';
    const page = Number(searchParams.get('page') || '1');
    if (!['series', 'movies'].includes(type))
      return json({ success: false, error: 'Invalid type. Must be "series" or "movies".' }, 400);
    if (!Number.isInteger(page) || page < 1)
      return json({ success: false, error: 'Page must be 1 or greater.' }, 400);

    const path = type === 'movies'
      ? (page > 1 ? `/category/movies/page/${page}/` : '/category/movies/')
      : (page > 1 ? `/series/page/${page}/` : '/series/');
    const { html, baseUrl } = await fetchPage(path);
    const results = scrapeMediaList(html);
    const pagination = scrapePagination(html);

    return json({
      success: true,
      data: {
        baseUrl,
        catalogUrl: baseUrl + path,
        catalogType: type,
        currentPage: pagination.currentPage,
        totalPages: pagination.totalPages,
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
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
