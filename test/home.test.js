import test from 'node:test';
import assert from 'node:assert/strict';
import homeHandler from '../api/home.js';

const homeHtml = `<html><body>
  <section><h3>Latest Episodes</h3><ul><li><article>
    <img alt="Classroom of the Elite 4x16" src="https://image.tmdb.org/t/p/w780/episode.jpg">
    <span>4x16</span><h5>S 4 | E 16</h5><a href="/episode/classroom-of-the-elite-4x16/">View</a>
  </article></li></ul></section>
  <section><h3>Latest Series</h3><ul><li id="post-101" class="type-series"><article>
    <h2 class="entry-title">Classroom of the Elite</h2><span>TMDB 8.459</span>
    <img alt="Classroom of the Elite" src="https://image.tmdb.org/t/p/w780/series.jpg">
    <a href="/series/classroom-of-the-elite-hindi-dub">View Series</a>
  </article></li></ul></section>
  <section><h3>Latest Movies</h3><ul><li id="post-201" class="type-movies"><article>
    <h2 class="entry-title">Forgotten Island</h2><span>TMDB 7.959</span>
    <img alt="Forgotten Island" src="https://image.tmdb.org/t/p/w780/movie.jpg">
    <a href="/movies/forgotten-island">View Movie</a>
  </article></li></ul></section>
  <ul class="az-lst"><li><a href="/letter/A">A</a></li><li><a href="/letter/B">B</a></li></ul>
</body></html>`;

test('home endpoint populates current heading-based episode, series, movie, and letter sections', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(homeHtml, { status: 200, headers: { 'content-type': 'text/html' } });
  try {
    const response = await homeHandler(new Request('https://api.example/home'));
    const body = await response.json();
    assert.equal(body.success, true);
    assert.equal(body.data.latestEpisodes.length, 1);
    assert.equal(body.data.latestEpisodes[0].title, 'Classroom of the Elite');
    assert.deepEqual(body.data.latestEpisodes[0].episodeNumber, { season: 4, episode: 16, full: '4x16' });
    assert.equal(body.data.latestSeries[0].title, 'Classroom of the Elite');
    assert.equal(body.data.latestMovies[0].title, 'Forgotten Island');
    assert.deepEqual(body.data.alphabetNav.map(item => item.letter), ['A', 'B']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

const featuredHtml = `<html><body>
  <div class="gs_logo_single--wrapper">
    <img data-src="/public/img/slider/Naruto.png" alt="Naruto">
    <a href="/s?q=naruto"></a>
  </div>
  <section><h3>Latest Series</h3><ul><li id="post-101" class="type-series"><article>
    <h2 class="entry-title">Classroom of the Elite</h2><span>TMDB 8.459</span>
    <img alt="Classroom of the Elite" src="https://image.tmdb.org/t/p/w780/series.jpg">
    <a href="/series/classroom-of-the-elite-hindi-dub">View Series</a>
  </article></li></ul></section>
</body></html>`;

test('featured images and search links are returned as absolute URLs', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(featuredHtml, { status: 200, headers: { 'content-type': 'text/html' } });
  try {
    const response = await homeHandler(new Request('https://api.example/home'));
    const body = await response.json();
    assert.equal(body.success, true);
    assert.equal(body.data.featured[0].title, 'Naruto');
    assert.equal(body.data.featured[0].image, 'https://tooniboy.xyz/public/img/slider/Naruto.png');
    assert.equal(body.data.featured[0].searchUrl, 'https://tooniboy.xyz/s?q=naruto');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
