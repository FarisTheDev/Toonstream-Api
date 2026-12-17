import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeHtml,
  scrapeMediaList,
  scrapeNamedMediaList,
  scrapePostList,
  scrapePagination,
} from '../lib/helper.js';

function card({ id, type, title, slug, poster, rating }) {
  const typeLabel = type === 'series' ? 'Series' : 'Movie';
  const className = type === 'series' ? 'type-series category-anime' : 'type-movies category-animation';
  return `<li class="${className}" id="post-${id}">
    <article class="post-card">
      <a href="/${type === 'series' ? 'series' : 'movies'}/${slug}" class="lnk-blk"></a>
      <h2 class="entry-title">${title}</h2>
      <span class="vote"><span>TMDB</span> ${rating}</span>
      <img alt="${title}" src="https://image.tmdb.org/t/p/w780/${slug}.jpg">
      <span>View ${typeLabel}</span>
    </article>
  </li>`;
}

const seriesItems = [
  card({ id: 101, type: 'series', title: 'Classroom of the Elite', slug: 'classroom-of-the-elite', poster: '', rating: '8.459' }),
  card({ id: 102, type: 'series', title: 'The Detective Is Already Dead', slug: 'the-detective-is-already-dead', poster: '', rating: '5.6' }),
].join('\n');
const movieItems = [
  card({ id: 201, type: 'movie', title: 'Forgotten Island', slug: 'forgotten-island', poster: '', rating: '7.959' }),
  card({ id: 202, type: 'movie', title: 'Steps', slug: 'steps', poster: '', rating: '6.1' }),
].join('\n');
const fixture = `<html><body>
  <section><h3>Latest Series</h3><div class="post-list"><ul class="post-lst">${seriesItems}</ul></div></section>
  <section><h3>Latest Movies</h3><div class="post-list"><ul class="post-lst">${movieItems}</ul></div></section>
  <div class="nav-links"><a href="/series/page/1/" class="page-link current">1</a><a class="page-link" href="/series/page/2/">2</a><a class="next" href="/series/page/2/">NEXT</a></div>
</body></html>`;

test('scrapes media cards with flexible attribute order and preserves metadata', () => {
  const results = scrapeNamedMediaList(fixture, /latest\s+series/i);
  assert.equal(results.length, 2);
  assert.equal(results[0].title, 'Classroom of the Elite');
  assert.equal(results[0].url, '/series/classroom-of-the-elite');
  assert.equal(results[0].image, 'https://image.tmdb.org/t/p/w500/classroom-of-the-elite.jpg');
  assert.equal(results[0].rating, '8.459');
  assert.equal(results[0].contentType, 'series');
  assert.deepEqual(results.map(item => item.id), ['post-101', 'post-102']);
});

test('selects only the heading-associated media list', () => {
  const series = scrapeNamedMediaList(fixture, /latest\s+series/i);
  const movies = scrapeNamedMediaList(fixture, /latest\s+movies/i);
  assert.deepEqual(series.map(item => item.contentType), ['series', 'series']);
  assert.deepEqual(movies.map(item => item.contentType), ['movie', 'movie']);
});

test('supports legacy widget IDs and returns no unrelated content for an unknown ID', () => {
  const html = `<section id="widget_list_movies_series-2"><ul>${seriesItems}</ul></section>`;
  assert.equal(scrapePostList(html, 'widget_list_movies_series-2').length, 2);
  assert.deepEqual(scrapePostList(html, 'missing-widget'), []);
});

test('scrapes pagination links when class and href attributes appear in either order', () => {
  const pagination = scrapePagination(fixture);
  assert.equal(pagination.currentPage, 1);
  assert.equal(pagination.totalPages, 2);
  assert.equal(pagination.hasNextPage, true);
  assert.equal(pagination.nextPageUrl, '/series/page/2/');
  assert.deepEqual(pagination.pages.map(page => page.page), [1, 2]);
});

test('decodes common HTML entities and numeric punctuation', () => {
  assert.equal(decodeHtml('Tom &amp; Jerry &#8217; &lt;ok&gt;'), 'Tom & Jerry ’ <ok>');
});
