// api/movies_page.js
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import { scrapeMediaList, scrapeNamedMediaList, scrapePostList, scrapePagination, json, guardMethod } from '../lib/helper.js';

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const page = Number(new URL(request.url).searchParams.get('page') || '1');
    if (!Number.isInteger(page) || page < 1)
      return json({ success: false, error: 'Page must be 1 or greater.' }, 400);

    // /movies/ currently returns an upstream 500. The public catalogue is
    // available at /category/movies/ instead.
    const path = page > 1
      ? `/category/movies/page/${page}/`
      : '/category/movies/';
    const { html, baseUrl } = await fetchPage(path);
    const movies = scrapeMediaList(html);
    const pagination = scrapePagination(html);
    const namedRandom = scrapeNamedMediaList(html, /random\s+movies/i);
    const randomMovies = namedRandom.length ? namedRandom : scrapePostList(html, 'widget_list_movies_series-5');
    const pageTitle = html.match(/<[^>]*class=["'][^"']*section-title[^"']*["'][^>]*>(.*?)<\/[^>]+>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() || 'Movies';

    return json({
      success: true,
      data: {
        baseUrl,
        pageUrl: baseUrl + path,
        pageType: 'movies',
        pageNumber: page,
        pageTitle,
        scrapedAt: new Date().toISOString(),
        movies,
        pagination,
        randomMovies,
      },
      stats: {
        moviesCount: movies.length,
        randomMoviesCount: randomMovies.length,
        currentPage: pagination.currentPage,
        totalPages: pagination.totalPages,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
