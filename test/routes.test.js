import test from 'node:test';
import assert from 'node:assert/strict';
import moviesPageHandler from '../api/movies_page.js';
import categoryHandler from '../api/category.js';
import singleMoviesHandler from '../api/s_movies.js';

const upstreamHtml = `<html><body>
  <section class="listing"><h1>Movies</h1><ul class="catalog-items">
    <li id="post-301" class="type-movies category-movies"><article>
      <h2 class="entry-title">Forgotten Island</h2><span>TMDB 7.959</span>
      <img alt="Forgotten Island" src="https://image.tmdb.org/t/p/w780/island.jpg">
      <a href="/movies/forgotten-island" class="lnk-blk"></a><span>View Movie</span>
    </article></li>
  </ul></section>
</body></html>`;

async function withMockedFetch(callback) {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  globalThis.fetch = async input => {
    requestedUrl = String(input);
    return new Response(upstreamHtml, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  try {
    return await callback(() => requestedUrl);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('movies endpoint scrapes the live category page instead of broken /movies/', async () => {
  await withMockedFetch(async getRequestedUrl => {
    const response = await moviesPageHandler(new Request('https://api.example/movies'));
    const body = await response.json();
    assert.equal(getRequestedUrl(), 'https://tooniboy.xyz/category/movies/');
    assert.equal(body.success, true);
    assert.equal(body.data.movies.length, 1);
    assert.equal(body.data.movies[0].title, 'Forgotten Island');
    assert.equal(body.data.movies[0].contentType, 'movie');
  });
});

test('category endpoint parses cards from the current listing structure', async () => {
  await withMockedFetch(async getRequestedUrl => {
    const response = await categoryHandler(new Request('https://api.example/category?path=movies'));
    const body = await response.json();
    assert.equal(getRequestedUrl(), 'https://tooniboy.xyz/category/movies/');
    assert.equal(body.success, true);
    assert.equal(body.total_items, 1);
    assert.equal(body.items[0].url, '/movies/forgotten-island');
  });
});

test('s_movies endpoint uses the shared flexible media-card parser', async () => {
  await withMockedFetch(async getRequestedUrl => {
    const url = encodeURIComponent('https://tooniboy.xyz/category/movies/');
    const response = await singleMoviesHandler(new Request(`https://api.example/api/s_movies?url=${url}`));
    const body = await response.json();
    assert.equal(getRequestedUrl(), 'https://tooniboy.xyz/category/movies/');
    assert.equal(body.results.length, 1);
    assert.equal(body.results[0].title, 'Forgotten Island');
    assert.match(body.results[0].poster, /island\.jpg$/);
  });
});
