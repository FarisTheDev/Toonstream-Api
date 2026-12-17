// api/series_page.js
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

    const path = page > 1 ? `/series/page/${page}/` : '/series/';
    const { html, baseUrl } = await fetchPage(path);
    const series = scrapeMediaList(html);
    const pagination = scrapePagination(html);
    const namedRandom = scrapeNamedMediaList(html, /random\s+series/i);
    const randomSeries = namedRandom.length ? namedRandom : scrapePostList(html, 'widget_list_movies_series-4');
    const pageTitle = html.match(/<[^>]*class=["'][^"']*section-title[^"']*["'][^>]*>(.*?)<\/[^>]+>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() || 'Series';

    return json({
      success: true,
      data: {
        baseUrl,
        pageUrl: baseUrl + path,
        pageType: 'series',
        pageNumber: page,
        pageTitle,
        scrapedAt: new Date().toISOString(),
        series,
        pagination,
        randomSeries,
      },
      stats: {
        seriesCount: series.length,
        randomSeriesCount: randomSeries.length,
        currentPage: pagination.currentPage,
        totalPages: pagination.totalPages,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
