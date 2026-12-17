import test from 'node:test';
import assert from 'node:assert/strict';
import searchHandler from '../api/search.js';

const searchHtml = `<html><body>
  <section><h2>All</h2><ul class="results">
    <li class="type-series"><article><h2 class="entry-title">Naruto</h2><span>TMDB 8.3</span><img alt="Naruto" src="https://image.tmdb.org/t/p/w780/naruto.jpg"><a href="/series/naruto">View Series</a></article></li>
    <li class="type-movies"><article><h2 class="entry-title">The Last: Naruto the Movie</h2><span>TMDB 7.745</span><img alt="The Last: Naruto the Movie" src="https://image.tmdb.org/t/p/w780/last.jpg"><a href="/movies/the-last-naruto-the-movie">View Movie</a></article></li>
  </ul></section>
  <section><h3>Random Series</h3><ul>
    <li><article><h2>Random Show</h2><img alt="Random Show" src="https://image.tmdb.org/t/p/w780/random.jpg"><a href="/series/random-show">View Series</a></article></li>
  </ul></section>
</body></html>`;

test('search endpoint uses Tooniboy /s?q= route and parses the results list', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  globalThis.fetch = async input => {
    requestedUrl = String(input);
    return new Response(searchHtml, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  try {
    const response = await searchHandler(new Request('https://api.example/api/search?q=naruto'));
    const body = await response.json();
    assert.equal(requestedUrl, 'https://tooniboy.xyz/s?q=naruto');
    assert.equal(body.success, true);
    assert.equal(body.data.hasResults, true);
    assert.equal(body.data.results.length, 2);
    assert.equal(body.stats.seriesCount, 1);
    assert.equal(body.stats.moviesCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
