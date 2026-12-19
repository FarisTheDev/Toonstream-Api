import test from 'node:test';
import assert from 'node:assert/strict';
import seriesHandler from '../api/series.js';

// Episodes in per-season containers, with class order changed from the old
// parser's exact literal, mixed label styles ("1x1", "Episode 1", "2x5"), and
// season 3 advertised but empty on the page.
const seriesHtml = `<html><body>
  <h1 class="entry-title">Cool Show</h1>
  <figure><img src="https://img.example/cover.jpg"></figure>
  <span class="year">2020</span>
  <div class="seasons">
    <a data-season="1">Season 1</a>
    <a data-season="2">Season 2</a>
    <a data-season="3">Season 3</a>
  </div>
  <div id="seasons-1"><ul>
    <li><article class="episodes post dfx fcl">
      <img src="https://img.example/s1e1.jpg">
      <span class="num-epi">1x1</span>
      <h2 class="entry-title"><a href="/episode/cool-show-1x1/">First</a></h2>
    </article></li>
    <li><article class="episodes post dfx fcl">
      <img src="https://img.example/s1e2.jpg">
      <span class="num-epi">1x2</span>
      <h2 class="entry-title"><a href="/episode/cool-show-1x2/">Second</a></h2>
    </article></li>
  </ul></div>
  <div id="seasons-2"><ul>
    <li><article class="post dfx fcl episodes">
      <img src="https://img.example/s2e1.jpg">
      <span class="num-epi">Episode 1</span>
      <h2 class="entry-title"><a href="/episode/cool-show-return/">Return</a></h2>
    </article></li>
    <li><article class="post dfx fcl episodes">
      <img src="https://img.example/s2e5.jpg">
      <h2 class="entry-title"><a href="/episode/cool-show-2x5/">Leap</a></h2>
    </article></li>
  </ul></div>
</body></html>`;

test('parses episodes despite class reordering and groups them into the right seasons', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    if (String(input).includes('/series/cool-show')) {
      return new Response(seriesHtml, { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };
  try {
    const response = await seriesHandler(new Request('https://api.example/api/series?slug=cool-show'));
    const body = await response.json();
    assert.equal(response.status, 200);

    const seasons = body.data.seasons;
    assert.deepEqual(body.data.requestedSeasons, [1, 2, 3]);

    // Season 1: both AxB-labelled episodes.
    assert.deepEqual(seasons[0].episodes.map(ep => ep.episodeNumber), ['1x1', '1x2']);
    assert.equal(seasons[0].episodes[0].title, 'First');

    // Season 2: "Episode 1" resolves via the #seasons-2 container, and the
    // unlabelled card resolves via its "-2x5" URL.
    assert.deepEqual(seasons[1].episodes.map(ep => ep.episodeNumber), ['2x1', '2x5']);
    assert.equal(seasons[1].episodes[0].title, 'Return');
    assert.equal(seasons[1].episodes[0].image, 'https://img.example/s2e1.jpg');
    assert.equal(seasons[1].episodes[1].title, 'Leap');

    // Season 3 is advertised on the page — it must appear even when empty.
    assert.equal(seasons[2].seasonNumber, 3);
    assert.deepEqual(seasons[2].episodes, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// A layout where season 2's episodes live on their own page, linked from the
// season tabs — previously these seasons came back missing entirely.
const lazyMainHtml = `<html><body>
  <h1 class="entry-title">Lazy Show</h1>
  <div class="seasons">
    <a data-season="1" href="/series/lazy-show/season/1/">Season 1</a>
    <a data-season="2" href="/series/lazy-show/season/2/">Season 2</a>
  </div>
  <div id="seasons-1"><ul>
    <li><article class="episodes">
      <img src="https://img.example/s1e1.jpg">
      <span class="num-epi">1x1</span>
      <h2 class="entry-title"><a href="/episode/lazy-show-1x1/">Pilot</a></h2>
    </article></li>
  </ul></div>
</body></html>`;

const lazySeason2Html = `<html><body>
  <div id="seasons-2"><ul>
    <li><article class="episodes">
      <img src="https://img.example/s2e1.jpg">
      <span class="num-epi">2x1</span>
      <h2 class="entry-title"><a href="/episode/lazy-show-2x1/">Rise</a></h2>
    </article></li>
    <li><article class="episodes">
      <img src="https://img.example/s2e2.jpg">
      <span class="num-epi">2x2</span>
      <h2 class="entry-title"><a href="/episode/lazy-show-2x2/">Fall</a></h2>
    </article></li>
  </ul></div>
</body></html>`;

test('follows season tab links to load seasons that lazy-load their episodes', async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url.pathname);
    if (url.pathname === '/series/lazy-show/') return new Response(lazyMainHtml, { status: 200 });
    if (url.pathname === '/series/lazy-show/season/2/') return new Response(lazySeason2Html, { status: 200 });
    return new Response('Not found', { status: 404 });
  };
  try {
    const response = await seriesHandler(new Request('https://api.example/api/series?slug=lazy-show'));
    const body = await response.json();
    assert.equal(response.status, 200);

    const seasons = body.data.seasons;
    assert.deepEqual(seasons.map(season => season.seasonNumber), [1, 2]);

    // Season 1 was inline — its page must not be fetched.
    assert.ok(!requested.includes('/series/lazy-show/season/1/'));
    // Season 2 had no inline episodes — its page must be fetched and merged.
    assert.ok(requested.includes('/series/lazy-show/season/2/'));
    assert.deepEqual(seasons[1].episodes.map(ep => ep.episodeNumber), ['2x1', '2x2']);
    assert.deepEqual(seasons[1].episodes.map(ep => ep.title), ['Rise', 'Fall']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a broken season page does not fail the whole series response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === '/series/lazy-show/') return new Response(lazyMainHtml, { status: 200 });
    return new Response('Not found', { status: 500 });
  };
  try {
    const response = await seriesHandler(new Request('https://api.example/api/series?slug=lazy-show'));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.seasons[0].episodes.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Mirrors the live markup quirks found in production: heading attributes in
// arbitrary order, counts wrapped in <strong>, a vote badge split across
// spans, and comma-separated taxonomy links.
const tolerantHtml = `<html><head><title>Cool Show - Tooniboy</title></head><body>
  <h1 data-x="1" class="x entry-title y">Cool Show</h1>
  <figure><img data-lazy-src="https://img.example/cover.jpg" alt="Cool Show"></figure>
  <div class="vote"><span>TMDB</span> <span class="num">8.5</span></div>
  <span class="year">2020</span>
  <p><strong>18</strong> Seasons <strong>500</strong> Episodes</p>
  <span class="genres"><a href="/category/animation">Animation</a>, <a href="/category/hindi">Hindi</a></span>
  <div class="loadactor"><p><a href="/cast/a">Actor A</a>, <a href="/cast/b">Actor B</a></p></div>
  <div class="seasons"><a data-season="1">Season 1</a><a data-season="2">Season 2</a></div>
</body></html>`;

test('series metadata survives attribute-order drift and junk separators', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    if (String(input).includes('/series/cool-show')) {
      return new Response(tolerantHtml, { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };
  try {
    const response = await seriesHandler(new Request('https://api.example/api/series?slug=cool-show'));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.title, 'Cool Show');
    assert.equal(body.data.image, 'https://img.example/cover.jpg');
    assert.equal(body.data.rating, '8.5');
    assert.equal(body.data.year, '2020');
    assert.equal(body.data.totalSeasons, 18);
    assert.equal(body.data.totalEpisodes, 500);
    assert.deepEqual(body.data.categories, ['Animation', 'Hindi']);
    assert.deepEqual(body.data.cast, ['Actor A', 'Actor B']);
    assert.deepEqual(body.data.requestedSeasons, [1, 2]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
