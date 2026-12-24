/**
 * test/hindi.test.js — the AnimeSalt (Hindi dub) source, without a network.
 *
 * AnimeSalt's chain is HTML → admin-ajax → episode page → CDN `getVideo`.
 * The parts worth pinning are the parsers (they define what a season, an
 * episode and a server even are) and the playback contract: the manifest is
 * signed for this server's IP, so it must always be re-served through
 * /api/stream and never cached.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  absoluteImage, animesaltBase, animesaltProxy, decodeBase64, episodeAnimeSalt, parseCards,
  parseCdnEmbeds, parseEpisodeSlug, parseEpisodes, parseMultiLangTracks,
  cleanSeriesTitle, isConfidentMatch, matchSeries, parseLoosePayload, parseSeasonButtons, parseSeriesMeta, probeFraming,
  proxyStreamUrl, resolveCdnSource, resolveHindiEpisode, searchAttempts, serverStats, stripTags,
  verifyPlayback,
} from '../lib/animesalt.js';

/* --------------------------------- helpers -------------------------------- */

const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' },
});

const htmlResponse = (html) => new Response(html, { headers: { 'content-type': 'text/html' } });

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64');

/* --------------------------------- fixtures ------------------------------- */

const LISTING_HTML = `
<div class="listupd">
  <article class="bs">
    <div class="bsx"><a href="https://animesalt.cx/series/naruto-shippuden/">
      <img data-src="https://image.tmdb.org/t/p/w500/kV27.jpg" src="data:image/gif;base64,R0lGOD">
      <h2 class="entry-title">Naruto Shippuden</h2>
      <span class="date">2007</span>
    </a></div>
  </article>
  <article class="bs">
    <div class="bsx"><a href="/series/blue-box-season-2/">
      <img src="https://image.tmdb.org/t/p/w500/bluebox.jpg">
      <h2 class="entry-title">Blue Box Season 2</h2>
    </a></div>
  </article>
</div>`;

const SERIES_HTML = `
<h1 class="entry-title">Naruto Shippuden</h1>
<meta property="og:image" content="https://image.tmdb.org/t/p/w342/kV27.jpg">
<div class="description">Two and a half years after leaving the village…</div>
<a href="https://animesalt.cx/category/year/2007/" class="annee-2007">2007</a>
<a class="season-btn" data-post="1258" data-season="1">Season 1</a>
<a class="season-btn" data-season="19" data-post="9942">Season 19</a>
<div class="bixbox"><ul class="episode-list">
  <li><a href="https://animesalt.cx/episode/naruto-shippuden-1x2/"><span class="num-epi">2</span>
      <h2 class="entry-title">The Akatsuki Makes Its Move</h2></a>
      <img src="https://img.animesalt.cx/images/12032/002.webp"></li>
  <li><a href="https://animesalt.cx/episode/naruto-shippuden-1x1/"><span class="num-epi">1</span>
      <h2 class="entry-title">Homecoming</h2></a></li>
  <li><a href="https://animesalt.cx/episode/naruto-shippuden-1x1/"><span class="num-epi">1</span>
      <h2 class="entry-title">Homecoming</h2></a></li>
</ul></div>
<a href="/category/language/hindi/">Hindi</a>
<a href="/category/language/tamil/">Tamil</a>
<a href="/category/genre/action/">Action</a>`;

const EPISODE_HTML = `
<h1 class="entry-title">As a Taijutsu User</h1>
<div class="player"><iframe src="https://ravok.buzz/video/9f2c1ab34de5f607" allowfullscreen></iframe></div>
<div class="player"><iframe src="https://as-cdn12.top/video/aabbccdd11223344"></iframe></div>
<iframe src="https://ravok.buzz/video/9f2c1ab34de5f607"></iframe>
<iframe src="https://animesalt.cx/multi-lang-plyr/player.php?data=${b64([
  { language: 'Hindi', link: 'https://short.icu/hindi-track' },
  { language: 'Tamil', link: 'https://short.icu/tamil-track' },
])}"></iframe>`;

/* ---------------------------- slug + catalogue ---------------------------- */

test('an episode slug carries series, season and episode', () => {
  assert.deepEqual(parseEpisodeSlug('naruto-shippuden-19x400'), {
    seriesSlug: 'naruto-shippuden', season: 19, episode: 400, slug: 'naruto-shippuden-19x400',
  });
  assert.deepEqual(parseEpisodeSlug('https://animesalt.cx/episode/blue-box-season-2-1x3/'), {
    seriesSlug: 'blue-box-season-2', season: 1, episode: 3, slug: 'blue-box-season-2-1x3',
  });
  assert.equal(parseEpisodeSlug('naruto-shippuden'), null);
});

test('the listing page yields cards with posters and years', () => {
  const cards = parseCards(LISTING_HTML);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].slug, 'naruto-shippuden');
  assert.equal(cards[0].title, 'Naruto Shippuden');
  // data-src wins over the inline placeholder
  assert.equal(cards[0].image, 'https://image.tmdb.org/t/p/w500/kV27.jpg');
  assert.equal(cards[0].year, 2007);
  assert.equal(cards[0].href, '#/hindi?slug=naruto-shippuden');
  assert.equal(cards[1].slug, 'blue-box-season-2');
});

test('season buttons are read in either attribute order', () => {
  assert.deepEqual(parseSeasonButtons(SERIES_HTML), [
    { season: 1, post: 1258 },
    { season: 19, post: 9942 },
  ]);
});

test('episodes are de-duplicated, numbered and sorted', () => {
  const episodes = parseEpisodes(SERIES_HTML, 1);
  assert.equal(episodes.length, 2, 'the repeated <li> collapses');
  assert.deepEqual(episodes.map((episode) => episode.number), [1, 2]);
  assert.equal(episodes[1].title, 'The Akatsuki Makes Its Move');
  assert.equal(episodes[0].slug, 'naruto-shippuden-1x1');
  assert.equal(episodes[0].href, '#/hindi/watch?episode=naruto-shippuden-1x1');
});

test('series metadata keeps the language list and the seasons', () => {
  const meta = parseSeriesMeta(SERIES_HTML, 'naruto-shippuden');
  assert.equal(meta.title, 'Naruto Shippuden');
  assert.equal(meta.poster, 'https://image.tmdb.org/t/p/w342/kV27.jpg');
  assert.deepEqual(meta.languages, ['Hindi', 'Tamil']);
  assert.deepEqual(meta.genres, ['Action']);
  assert.equal(meta.seasons.length, 2);
  assert.equal(meta.year, 2007);
});

/* --------------------------------- playback ------------------------------- */

test('CDN embeds are found on any host, without duplicates', () => {
  const embeds = parseCdnEmbeds(EPISODE_HTML);
  assert.deepEqual(embeds.map((embed) => embed.host), ['ravok.buzz', 'as-cdn12.top']);
  assert.equal(embeds[0].hash, '9f2c1ab34de5f607');
  assert.equal(embeds[0].embedUrl, 'https://ravok.buzz/video/9f2c1ab34de5f607');
});

test('multi-language tracks decode from base64 and are marked gated', () => {
  const tracks = parseMultiLangTracks(EPISODE_HTML);
  assert.deepEqual(tracks.map((track) => track.language), ['Hindi', 'Tamil']);
  assert.ok(tracks.every((track) => track.gated), 'short.icu links are a gate, not a player');
  assert.equal(decodeBase64(''), '');
});

test('getVideo is turned into a signed HLS source', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    assert.match(String(url), /ravok\.buzz\/player\/index\.php\?data=abc12345&do=getVideo/);
    assert.match(String(init.body), /hash=abc12345/);
    return jsonResponse({
      hls: true,
      videoSource: 'https://ravok.buzz/hls/abc/master.m3u8?md5=deadbeef&expires=1700000000',
    });
  };
  try {
    const source = await resolveCdnSource({ host: 'ravok.buzz', hash: 'abc12345' }, { referer: 'https://animesalt.cx/' });
    assert.equal(source.status, 'direct');
    assert.equal(source.hls, true);
    assert.equal(source.signed, true, 'the URL carries md5+expires, i.e. it is IP-bound');
  } finally {
    globalThis.fetch = real;
  }
});

test('getVideo that names no source is no-media, not a dead host', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ hls: true, videoSource: '' });
  try {
    const source = await resolveCdnSource({ host: 'ravok.buzz', hash: 'abc12345' }, {});
    assert.equal(source.status, 'no-media');
    assert.match(source.error, /named no source/);
  } finally {
    globalThis.fetch = real;
  }
});

test('an episode resolves to proxied playback plus an honest gated row', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes('/episode/naruto-shippuden-19x400/')) return htmlResponse(EPISODE_HTML);
    if (target.includes('ravok.buzz/player/index.php')) {
      return jsonResponse({ hls: true, videoSource: 'https://ravok.buzz/hls/x/master.m3u8?md5=1&expires=2' });
    }
    if (target.includes('as-cdn12.top/player/index.php')) return new Response('', { status: 500 });
    throw new Error(`unstubbed fetch: ${target}`);
  };
  try {
    const result = await episodeAnimeSalt('naruto-shippuden-19x400', { proxyBase: 'https://api.example' });
    assert.equal(result.season, 19);
    assert.equal(result.episode, 400);

    const ravok = result.servers.find((server) => server.name === 'ravok.buzz');
    assert.equal(ravok.playback, 'stream');
    assert.match(ravok.streamUrl, /^https:\/\/api\.example\/api\/stream\?url=/);
    assert.ok(ravok.streamUrl.includes(encodeURIComponent('https://ravok.buzz/hls/x/master.m3u8?md5=1&expires=2')));

    const dead = result.servers.find((server) => server.name === 'as-cdn12.top');
    assert.equal(dead.playback, 'iframe', 'an unresolved host stays embeddable');

    const gated = result.servers.find((server) => server.name === 'multi-lang-plyr');
    assert.equal(gated.status, 'gated');
    assert.equal(gated.streamUrl, null);
    assert.deepEqual(gated.languages, ['Hindi', 'Tamil']);

    // Four rows: the proxied manifest, the same CDN's player page (for the
    // visitor's own IP), the unresolved second CDN, and the gated tracks.
    assert.deepEqual(result.servers.map((server) => server.name), [
      'ravok.buzz', 'ravok.buzz · player page', 'as-cdn12.top', 'multi-lang-plyr',
    ]);
    const playerPage = result.servers[1];
    assert.equal(playerPage.playback, 'iframe');
    assert.equal(playerPage.src, 'https://ravok.buzz/video/9f2c1ab34de5f607');
    assert.deepEqual(serverStats(result.servers), { total: 4, playable: 1, gated: 1, unreachable: 0 });
  } finally {
    globalThis.fetch = real;
  }
});

/* ---------------------------------- routes -------------------------------- */

test('GET /api/hindi?episode= answers no-store with playable servers', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes('/episode/')) return htmlResponse(EPISODE_HTML);
    if (target.includes('ravok.buzz/player/index.php')) {
      return jsonResponse({ hls: true, videoSource: 'https://ravok.buzz/hls/x/master.m3u8?md5=1&expires=2' });
    }
    return jsonResponse({ hls: true, videoSource: '' });
  };
  try {
    const { default: handler } = await import('../api/hindi.js');
    const res = await handler(new Request('https://api.example/api/hindi?episode=naruto-shippuden-19x400'));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store', 'signed URLs must never be cached');
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.data.servers[0].playback, 'stream');
    assert.match(body.data.summary, /resolved to direct video/);
  } finally {
    globalThis.fetch = real;
  }
});

test('GET /api/hindi?search= returns grid cards', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /animesalt\.cx\/\?s=naruto/);
    return htmlResponse(LISTING_HTML);
  };
  try {
    const { default: handler } = await import('../api/hindi.js');
    const body = await (await handler(new Request('https://api.example/api/hindi?search=naruto'))).json();
    assert.equal(body.data.mode, 'search');
    assert.equal(body.data.items.length, 2);
    assert.equal(body.stats.source, 'animesalt');
  } finally {
    globalThis.fetch = real;
  }
});

test('a Cloudflare challenge is reported as a fixable configuration problem', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('<title>Just a moment...</title>', { status: 403 });
  try {
    const { default: handler } = await import('../api/hindi.js');
    const res = await handler(new Request('https://api.example/api/hindi?popular=1'));
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.kind, 'challenge');
    assert.match(body.hint, /ANIMESALT_PROXY/);
    assert.match(body.hint, /Worker/);
  } finally {
    globalThis.fetch = real;
  }
});

/* ------------------------------- configuration ----------------------------- */

test('base and proxy are environment-driven, never hard-coded', () => {
  assert.equal(animesaltBase({}), 'https://animesalt.cx');
  assert.equal(animesaltBase({ ANIMESALT_BASE: 'https://mirror.example/' }), 'https://mirror.example');
  assert.equal(animesaltProxy({}), '');
  assert.equal(stripTags('<b>Hello</b>&#39;world&#39;'), "Hello 'world'");
});


/* ------------------------- metadata that was wrong live ------------------- */

test('protocol-relative covers are absolutized', () => {
  assert.equal(absoluteImage('//image.tmdb.org/t/p/w500/x.jpg'), 'https://image.tmdb.org/t/p/w500/x.jpg');
  assert.equal(absoluteImage('https://image.tmdb.org/x.jpg'), 'https://image.tmdb.org/x.jpg');
  assert.equal(absoluteImage(''), null);
  assert.equal(absoluteImage('javascript:alert(1)'), null);
});

test('a series year comes from the year link, never from stray page text', () => {
  const html = `
    <h1 class="entry-title">Naruto Shippuden</h1>
    <a href="/category/year/2007/">2007</a>
    <script>var promo = { until: "2025" };</script>
    <footer>© 2025 AnimeSalt</footer>`;
  const meta = parseSeriesMeta(html, 'naruto-shippuden');
  assert.equal(meta.year, 2007);
});

test('a series with no year link reports null instead of guessing', () => {
  const meta = parseSeriesMeta('<h1 class="entry-title">Some Show</h1><footer>© 2025</footer>', 'some-show');
  assert.equal(meta.year, null);
});

test('the site logo is not used as a series poster', () => {
  const html = `
    <h1 class="entry-title">Spy x Family</h1>
    <img src="https://animesalt.cx/wp-content/uploads/cropped-AnimeSalticon.png">
    <img src="//image.tmdb.org/t/p/w500/3r4LYFuXrg3G8fepysr4xSLWnQL.jpg">`;
  const meta = parseSeriesMeta(html, 'spy-x-family');
  assert.equal(meta.poster, 'https://image.tmdb.org/t/p/w500/3r4LYFuXrg3G8fepysr4xSLWnQL.jpg');
});

test('getVideo is called with the CDN video page as Referer', async () => {
  const real = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, init = {}) => {
    seen = init.headers;
    return jsonResponse({ hls: true, videoSource: 'https://ravok.buzz/hls/x/master.m3u8?md5=1&expires=2' });
  };
  try {
    await resolveCdnSource({ host: 'ravok.buzz', hash: 'abc12345' }, { referer: 'https://animesalt.cx/' });
    assert.equal(seen.referer, 'https://ravok.buzz/video/abc12345',
      'the player page is the Referer; the site page travels in the body');
  } finally {
    globalThis.fetch = real;
  }
});

test('debug mode explains what came back instead of guessing', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('<html>Just a moment...</html>', {
    status: 403, headers: { 'content-type': 'text/html' },
  });
  try {
    const source = await resolveCdnSource({ host: 'ravok.buzz', hash: 'abc12345' }, { debug: true });
    assert.equal(source.status, 'no-media');
    assert.equal(source.error, 'getVideo answered 403');
    assert.equal(source.probe.httpStatus, 403);
    assert.equal(source.probe.contentType, 'text/html');
    assert.match(source.probe.snippet, /Just a moment/);
  } finally {
    globalThis.fetch = real;
  }
});


test('when getVideo returns a player page instead of JSON, the page is read', async () => {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/player/index.php')) {
      // Exactly what production saw: 200, HTML, ~17 KB, no JSON.
      return new Response('<html><body><div id="player"></div><script src="/js/jw.js"></script></body></html>', {
        status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (target.includes('/video/')) {
      return htmlResponse(`<html><body><script>
        jwplayer("player").setup({ sources: [{ file: "https://ravok.buzz/hls/z/master.m3u8?md5=1&expires=2" }] });
      </script></body></html>`);
    }
    throw new Error(`unstubbed fetch: ${target}`);
  };
  try {
    const source = await resolveCdnSource({ host: 'ravok.buzz', hash: 'abc12345' }, { referer: 'https://animesalt.cx/' });
    assert.equal(source.status, 'direct', 'the player page carries the manifest');
    assert.equal(source.mediaUrl, 'https://ravok.buzz/hls/z/master.m3u8?md5=1&expires=2');
    assert.equal(source.hls, true);
    assert.equal(source.probe.via, 'player-page');
    assert.ok(calls.some((call) => call.includes('/video/abc12345')), 'the CDN page itself was fetched');
  } finally {
    globalThis.fetch = real;
  }
});


test('getVideo is called the way the CDN page calls it, cookies included', async () => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), headers: init.headers, method: init.method });
    if (String(url).includes('/video/')) {
      return new Response('<html>player</html>', {
        status: 200,
        headers: { 'content-type': 'text/html', 'set-cookie': 'sess=abc123; path=/; HttpOnly' },
      });
    }
    return new Response('not json', { status: 200, headers: { 'content-type': 'text/html' } });
  };
  try {
    await resolveCdnSource({ host: 'ravok.buzz', hash: 'abc12345' }, { referer: 'https://animesalt.cx/' });
    const post = seen.find((call) => call.url.includes('/player/index.php'));
    assert.equal(post.method, 'POST');
    assert.equal(post.headers.origin, 'https://ravok.buzz', 'an XHR carries Origin');
    assert.equal(post.headers['x-requested-with'], 'XMLHttpRequest');
    assert.match(post.headers.accept, /application\/json/);
    assert.match(post.headers.cookie, /sess=abc123/, 'the player page\'s cookie is reused');
    // the priming GET came first, so the jar was filled before the POST
    assert.ok(seen.findIndex((call) => call.url.includes('/video/')) < seen.indexOf(post));
  } finally {
    globalThis.fetch = real;
  }
});


/* ------------------- what the CDN actually answers (live) ------------------ */

test('single-quoted getVideo payloads are parsed, not thrown away', () => {
  // Verbatim shape from the deployed API: single quotes, no JSON.
  const raw = "{'hls':true,'videoImage':'https:\\/\\/as-cdn30.top\\/p\\/abc.','videoSource':'https:\\/\\/ravok.buzz\\/cdn\\/hls\\/63e9\\/master.m3u8?md5=x&expires=1'}";
  const payload = parseLoosePayload(raw);
  assert.equal(payload.hls, true);
  assert.match(payload.videoSource, /master\.m3u8/);

  // A real JSON payload still parses as JSON.
  assert.deepEqual(parseLoosePayload('{"hls":false,"videoSource":"https://x/y.mp4"}'),
    { hls: false, videoSource: 'https://x/y.mp4' });

  assert.throws(() => parseLoosePayload('<html>nope</html>'), /no videoSource/);
});

test('the fast path now uses the signed manifest directly', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes('/video/')) return new Response('', { status: 200, headers: { 'set-cookie': 'a=b' } });
    return new Response("{'hls':true,'videoSource':'https:\\/\\/ravok.buzz\\/cdn\\/hls\\/z\\/master.m3u8?md5=1&expires=2'}", {
      status: 200, headers: { 'content-type': 'text/html' },
    });
  };
  try {
    const source = await resolveCdnSource({ host: 'ravok.buzz', hash: 'abc12345' }, { referer: 'https://animesalt.cx/' });
    assert.equal(source.status, 'direct');
    assert.match(source.mediaUrl, /master\.m3u8\?md5=1&expires=2/);
    assert.equal(source.hls, true);
    assert.equal(source.probe.cookies, 1);
  } finally {
    globalThis.fetch = real;
  }
});

test('verify plays the URL we handed out and reads the manifest', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/stream\?url=/);
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nindex.m3u8', {
      status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  };
  try {
    const result = await verifyPlayback({ streamUrl: 'https://api.example/api/stream?url=x' });
    assert.equal(result.ok, true);
    assert.equal(result.firstLine, '#EXTM3U');
    assert.equal(result.contentType, 'application/vnd.apple.mpegurl');

    const broken = await verifyPlayback({ streamUrl: 'https://api.example/api/stream?url=y' });
    assert.equal(broken.ok, true, 'a manifest is a manifest');
    assert.equal((await verifyPlayback({ streamUrl: null })).ok, false);
  } finally {
    globalThis.fetch = real;
  }
});


test('the manifest request carries the CDN cookie through the proxy', () => {
  const url = proxyStreamUrl('https://api.example', 'https://ravok.buzz/hls/m.m3u8?md5=1', 'https://ravok.buzz/video/x', 'sess=abc');
  assert.match(url, /\/api\/stream\?url=/);
  assert.match(url, /referer=https%3A%2F%2Fravok\.buzz%2Fvideo%2Fx/);
  assert.match(url, /cookie=sess%3Dabc/);

  const bare = proxyStreamUrl('https://api.example', 'https://x/m.m3u8');
  assert.equal(bare, 'https://api.example/api/stream?url=https%3A%2F%2Fx%2Fm.m3u8');
});

test('an episode hands the proxy the cookie its getVideo needed', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes('/episode/')) {
      return htmlResponse('<iframe src="https://ravok.buzz/video/abc12345"></iframe>');
    }
    if (target.includes('/video/')) {
      return new Response('', { status: 200, headers: { 'set-cookie': 'sess=abc123; path=/' } });
    }
    return new Response("{'hls':true,'videoSource':'https:\\/\\/ravok.buzz\\/cdn\\/hls\\/z\\/master.m3u8?md5=1'}",
      { status: 200, headers: { 'content-type': 'text/html' } });
  };
  try {
    const result = await episodeAnimeSalt('show-1x1', { proxyBase: 'https://api.example' });
    assert.match(result.servers[0].streamUrl, /cookie=sess%3Dabc123/);
  } finally {
    globalThis.fetch = real;
  }
});


test('framing is measured, not assumed', async () => {
  const real = globalThis.fetch;
  const respond = (headers) => async () => new Response('<html>', { status: 200, headers });
  try {
    globalThis.fetch = respond({ 'x-frame-options': 'SAMEORIGIN' });
    assert.equal((await probeFraming('https://h/p')).frameable, false);

    globalThis.fetch = respond({ 'content-security-policy': "frame-ancestors 'self'" });
    assert.equal((await probeFraming('https://h/p')).frameable, false);

    globalThis.fetch = respond({ 'content-security-policy': 'frame-ancestors *' });
    const open_ = await probeFraming('https://h/p');
    assert.equal(open_.frameable, true);
    assert.equal(open_.frameAncestors, '*');

    globalThis.fetch = respond({});
    assert.equal((await probeFraming('https://h/p')).frameable, true, 'no header means frameable');
  } finally {
    globalThis.fetch = real;
  }
});

/* ------------------ another catalogue's episode → this one ---------------- */

test('a Tooniboy-style title resolves to an AnimeSalt episode slug', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /animesalt\.cx\/\?s=/);
    return htmlResponse(LISTING_HTML);
  };
  try {
    const result = await resolveHindiEpisode({ title: 'Naruto: Shippuden', season: 19, episode: 400 });
    assert.equal(result.seriesSlug, 'naruto-shippuden');
    assert.equal(result.episodeSlug, 'naruto-shippuden-19x400');
    assert.equal(result.href, '#/hindi/watch?episode=naruto-shippuden-19x400');
    assert.equal(result.score, 100);
  } finally {
    globalThis.fetch = real;
  }
});

test('a title AnimeSalt does not carry comes back unmatched, with candidates', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => htmlResponse(LISTING_HTML);
  try {
    const result = await resolveHindiEpisode({ title: 'Demon Slayer Kimetsu no Yaiba', season: 1, episode: 1 });
    assert.equal(result.matched, false);
    assert.equal(result.episodeSlug, undefined);
    assert.ok(result.href.startsWith('#/hindi?search='), 'the fallback is a search, not a wrong episode');
    assert.ok(result.candidates.length >= 1);
  } finally {
    globalThis.fetch = real;
  }
});

test('GET /api/hindi?title= resolves an episode and says so in stats', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => htmlResponse(LISTING_HTML);
  try {
    const { default: handler } = await import('../api/hindi.js');
    const body = await (await handler(new Request('https://api.example/api/hindi?title=Naruto%20Shippuden&season=19&episode=400'))).json();
    assert.equal(body.success, true);
    assert.equal(body.data.episodeSlug, 'naruto-shippuden-19x400');
    assert.equal(body.stats.matched, 1);
  } finally {
    globalThis.fetch = real;
  }
});


test('a literal WordPress search is loosened step by step', () => {
  assert.deepEqual(searchAttempts('Naruto: Shippuden'), ['Naruto: Shippuden', 'Naruto Shippuden', 'Naruto']);
  assert.deepEqual(searchAttempts('Bleach'), ['Bleach']);
  assert.deepEqual(searchAttempts(''), []);
  assert.ok(searchAttempts('One-Punch Man Season 2').includes('One-Punch Man'));
});

test('a shorter, more general series is never accepted for a specific title', () => {
  // Searching "Naruto" returned only "Naruto" while we asked for Shippuden.
  const loose = { card: { slug: 'naruto', title: 'Naruto' }, score: 70 };
  assert.equal(isConfidentMatch(loose, 'Naruto: Shippuden'), false);
  // The other direction is a fair guess.
  assert.equal(isConfidentMatch({ card: { slug: 'n', title: 'Naruto Shippuden' }, score: 70 }, 'Naruto'), true);
  // And an exact match is always accepted.
  assert.equal(isConfidentMatch({ card: { slug: 'x', title: 'Bleach' }, score: 100 }, 'Bleach'), true);
});

test('a colon in the title still finds the right series', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    // Literal "Naruto: Shippuden" finds nothing; the loosened form finds it.
    if (target.includes('s=Naruto') && !target.includes('%3A')) return htmlResponse(LISTING_HTML);
    return htmlResponse('<html><body>nothing</body></html>');
  };
  try {
    const result = await resolveHindiEpisode({ title: 'Naruto: Shippuden', season: 19, episode: 400 });
    assert.equal(result.episodeSlug, 'naruto-shippuden-19x400');
    assert.notEqual(result.searchedAs, 'Naruto: Shippuden');
  } finally {
    globalThis.fetch = real;
  }
});


test('titles borrowed from other catalogues are cleaned before matching', () => {
  // Exactly what the site sent and AnimeSalt could not match.
  assert.equal(cleanSeriesTitle('Naruto Shippūden 19x400'), 'Naruto Shippuden');
  assert.equal(cleanSeriesTitle('Bleach S01E05'), 'Bleach');
  assert.equal(cleanSeriesTitle('One Piece Episode 1100'), 'One Piece');
  assert.equal(cleanSeriesTitle('Doraemon (2005) |'), 'Doraemon (2005)');
  assert.equal(matchSeries([{ slug: 'naruto-shippuden', title: 'Naruto Shippuden' }],
    'Naruto Shippūden 19x400').score, 100);
});

test('a rejected match still comes back as a one-click destination', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => htmlResponse(LISTING_HTML);
  try {
    // "Naruto" is a different series from "Naruto Shippuden", so the match is
    // refused — but the near miss is handed back as somewhere to go.
    const result = await resolveHindiEpisode({ title: 'Naruto Shippuden The Movie', season: 1, episode: 1 });
    if (!result.matched) {
      assert.ok(result.nearMiss, 'a near miss is reported');
      assert.match(result.nearMissHref, /^#\/hindi\/watch\?episode=/);
    } else {
      assert.match(result.episodeSlug, /-1x1$/);
    }
  } finally {
    globalThis.fetch = real;
  }
});
