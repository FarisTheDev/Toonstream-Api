import test from 'node:test';
import assert from 'node:assert/strict';
import moviesHandler from '../api/movies.js';

// Mirrors the live markup quirks found in production: class attributes before
// tab/href attributes, taxonomy links comma-separated, synopsis only in the
// page meta, and role labels inside the cast list.
const movieHtml = `<html><head><title>The Last - Tooniboy</title></head><body>
  <h2 class="entry-title" data-a="1">The Last Movie</h2>
  <div class="post-thumbnail"><img src="https://img.example/p.jpg" alt="Poster"></div>
  <div class="bghd"><img src="https://img.example/b.jpg"></div>
  <div class="vote"><span>TMDB</span> 7.7</div>
  <span class="duration">1h 52m</span><span class="year">2014</span>
  <div class="description">
    <p>Language: Hindi-Eng</p>
    <p>Quality: 1080p</p>
    <p>Running time: 112 min</p>
  </div>
  <meta name="description" content="A great movie synopsis.">
  <ul class="cast-lst">
    <li><span>Director</span><p><a href="/cast/dir">Dir Person</a></p></li>
    <li><span>Cast</span><p><a href="/cast/a">Actor A</a><a href="/cast/b">Actor B</a></p></li>
  </ul>
  <span class="genres"><a href="/category/action">Action</a>, <a href="/category/animation">Animation</a></span>
  <span class="btn active" tab="ln0">Hindi</span>
  <div id="ln0" class="lrt on">
    <a class="btn on" href="#options-0">Server <span>1</span> <span class="server">VidPlay</span></a>
  </div>
  <div id="options-0" class="video on"><iframe data-src="//embed.example/e1"></iframe></div>
</body></html>`;

test('movie details survive attribute-order drift and fall back to meta description', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  globalThis.fetch = async input => {
    requestedUrl = String(input);
    return new Response(movieHtml, { status: 200 });
  };
  try {
    const response = await moviesHandler(new Request('https://api.example/api/movies?path=the-last-movie'));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.match(requestedUrl, /\/movies\/the-last-movie\/$/);

    const details = body.data.movieDetails;
    assert.equal(details.title, 'The Last Movie');
    assert.equal(details.description, 'A great movie synopsis.');
    assert.equal(details.rating, '7.7');
    assert.equal(details.year, '2014');
    assert.equal(details.duration, '1h 52m');
    assert.deepEqual(details.genres.map(genre => genre.name), ['Action', 'Animation']);
    assert.deepEqual(details.directors.map(person => person.name), ['Dir Person']);
    assert.deepEqual(details.cast.map(person => person.name), ['Actor A', 'Actor B']);
    assert.equal(details.language, 'Hindi-Eng');
    assert.equal(details.quality, '1080p');
    assert.equal(details.runningTime, '112 min');

    const video = body.data.videoOptions;
    assert.deepEqual(video.languages, [{ language: 'Hindi', tabId: 'ln0', active: true }]);
    assert.equal(video.servers[0].languageId, 'ln0');
    assert.deepEqual(video.servers[0].servers.map(server => server.serverName), ['VidPlay']);
    assert.equal(video.servers[0].servers[0].serverNumber, '1');
    assert.equal(video.servers[0].servers[0].targetId, 'options-0');
    assert.equal(video.iframes[0].optionId, 'options-0');
    assert.equal(video.iframes[0].originalSrc, 'https://embed.example/e1');
    assert.equal(
      video.iframes[0].src,
      'https://api.example/api/embed?url=https%3A%2F%2Fembed.example%2Fe1'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
