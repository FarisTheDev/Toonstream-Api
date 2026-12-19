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

function card(title, slug) {
  return `<li class="type-series"><article>
    <h2 class="entry-title">${title}</h2>
    <img alt="${title}" src="https://image.tmdb.org/t/p/w780/${slug}.jpg">
    <a href="/series/${slug}">View Series</a>
  </article></li>`;
}

test('prefers the results list over a larger random sidebar widget', async () => {
  const html = `<html><body>
    <main><div class="content"><h2>Results</h2><ul class="results">
      ${card('Result One', 'result-one')}${card('Result Two', 'result-two')}${card('Result Three', 'result-three')}
    </ul></div></main>
    <section class="widget"><h3>Random Series</h3><ul>
      ${card('Random A', 'random-a')}${card('Random B', 'random-b')}${card('Random C', 'random-c')}${card('Random D', 'random-d')}${card('Random E', 'random-e')}
    </ul></section>
  </body></html>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  try {
    const response = await searchHandler(new Request('https://api.example/api/search?q=result'));
    const body = await response.json();
    assert.equal(body.success, true);
    assert.deepEqual(body.data.results.map(item => item.title), ['Result One', 'Result Two', 'Result Three']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('returns compact result rows that have no poster image', async () => {
  const html = `<html><body><div class="search-results"><ul>
    <li><a href="/series/blue-lock">Blue Lock</a><span>2022</span></li>
    <li><a href="/movies/suzume">Suzume</a></li>
  </ul></div></body></html>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  try {
    const response = await searchHandler(new Request('https://api.example/api/search?q=blue'));
    const body = await response.json();
    assert.equal(body.success, true);
    assert.deepEqual(body.data.results.map(item => item.title), ['Blue Lock', 'Suzume']);
    assert.deepEqual(body.data.results.map(item => item.url), ['/series/blue-lock', '/movies/suzume']);
    assert.equal(body.data.results[0].contentType, 'series');
    assert.equal(body.data.results[1].contentType, 'movie');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
