// api/s_movies.js
export const config = { runtime: 'edge' };

import { fetchUrl } from '../lib/scrape.js';
import { scrapeMediaList, scrapePagination, json, guardMethod } from '../lib/helper.js';

export default async function handler(request) {
  const guard = guardMethod(request);
  if (guard) return guard;

  try {
    const { searchParams } = new URL(request.url);
    const url = searchParams.get('url');
    if (!url) return json({ success: false, error: 'Parameter "url" is required.' }, 400);

    const res = await fetchUrl(url);
    if (!res.ok) return json({ success: false, error: `Failed to fetch page: ${res.status}` }, res.status);
    const html = res.text();

    const parts = url.split('/').filter(Boolean);
    const category = parts[parts.length - 1] || 'movies';
    const categoryName = category.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
    const results = scrapeMediaList(html).map(item => ({
      id: item.id.replace(/^post-/, '') || item.url.split('/').filter(Boolean).pop() || '',
      title: item.title,
      url: item.url,
      poster: item.image,
    })).filter(item => item.title && item.url && item.id);
    const pagination = scrapePagination(html);

    return json({
      success: true,
      category,
      categoryName,
      results,
      pagination: {
        currentPage: pagination.currentPage,
        totalPages: pagination.totalPages,
        hasNextPage: pagination.hasNextPage,
        hasPrevPage: pagination.hasPrevPage,
      },
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
