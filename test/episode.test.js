import test from 'node:test';
import assert from 'node:assert/strict';
import episodeHandler, {
  parseSeriesMetadata,
  scrapeDownloadServers,
  scrapeEpisodes,
  scrapeIframeServers,
  scrapeEpisodeInfo,
  scrapeSeasons,
  detectedLanguages,
} from '../api/episode.js';

const episodeItems = [1, 2, 3].map(number => `
  <li><article class="episode-card">
    <img src="https://image.tmdb.org/t/p/w780/episode-${number}.jpg" alt="Episode ${number}">
    <span>${4}x${number}</span><h5>S 4 | E ${number}</h5>
    <a href="/episode/classroom-of-the-elite-4x${number}/">View</a>
  </article></li>`).join('\n');

const episodeHtml = `<html><head><title>Classroom of the Elite 4x2 - Tooniboy</title></head><body>
  <div class="post-thumbnail"><img alt="Image Classroom of the Elite" src="https://image.tmdb.org/t/p/w780/cover.jpg"></div>
  <div class="description">A student enters an elite school.</div>
  <span class="duration">24 min</span><span class="year">2017</span>
  <section class="downloads">
    <div class="server-card"><span>01</span><span>Ruby</span><span>Hindi-Eng-Jap</span><span>1080p</span><a href="https://video.example/ruby">Download</a></div>
    <div class="server-card"><span>02</span><span>FileSunny</span><span>Hindi-Eng-Jap</span><span>1080p</span><a href="https://video.example/filesunny">Download</a></div>
  </section>
  <div class="seasons">
    <a data-season="1" data-post="42">Season 1</a>
    <a data-post="42" data-season="2">Season 2</a>
    <a data-season="3" data-post="42">Season 3</a>
    <a data-season="4" data-post="42">Season 4</a>
  </div>
  <ul id="episode_by_temp">${episodeItems}</ul>
</body></html>`;

const searchHtml = `<html><body><ul class="results">
  <li id="post-101" class="type-series"><article>
    <h2 class="entry-title">Classroom of the Elite</h2>
    <img alt="Classroom of the Elite" src="https://image.tmdb.org/t/p/w780/classroom.jpg">
    <a href="/series/classroom-of-the-elite-hindi-dub">View Series</a>
  </article></li>
</ul></body></html>`;

const seriesHtml = `<html><body>
  <h1 class="entry-title">Classroom of the Elite</h1>
  <span class="vote">TMDB 8.5</span>
  <span class="genres"><a href="/category/animation">Animation</a><a href="/category/hindi">Hindi</a></span>
  <ul class="cast-lst"><li><a href="/cast/shoya-chiba">Shoya Chiba</a></li></ul>
  <div class="seasons"><a data-season="1">Season 1</a><a data-season="2">Season 2</a></div>
</body></html>`;

test('episode parsers read current season, episode labels, title, and download servers', () => {
  const info = scrapeEpisodeInfo(episodeHtml, 'classroom-of-the-elite-4x2');
  assert.equal(info.title, 'Classroom of the Elite 4x2');
  assert.equal(info.seriesTitle, 'Classroom of the Elite');
  assert.equal(info.year, '2017');
  assert.equal(info.image, 'https://image.tmdb.org/t/p/w500/cover.jpg');

  const seasons = scrapeSeasons(episodeHtml);
  assert.deepEqual(seasons.map(season => season.seasonNumber), [1, 2, 3, 4]);

  const episodes = scrapeEpisodes(episodeHtml);
  assert.equal(episodes.length, 3);
  assert.deepEqual(episodes.map(episode => episode.episodeNumber), ['4x1', '4x2', '4x3']);
  assert.equal(episodes[1].title, 'S 4 | E 2');
  assert.equal(episodes[1].image, 'https://image.tmdb.org/t/p/w500/episode-2.jpg');

  const servers = scrapeDownloadServers(episodeHtml);
  assert.equal(servers.length, 2);
  assert.equal(servers[0].name, 'Ruby');
  assert.equal(servers[0].src, 'https://video.example/ruby');
  assert.deepEqual(servers[0].languages, ['English', 'Hindi', 'Japanese']);
  assert.equal(servers[0].quality, '1080p');
  // Download links are not playable players — tell the frontend how to use them.
  assert.equal(servers[0].playback, 'download');
});

test('normalizes the source site\'s Japaneses label to Japanese', () => {
  assert.deepEqual(detectedLanguages('English Hindi Japaneses'), ['English', 'Hindi', 'Japanese']);
});

test('series metadata parser extracts linked genres, cast, rating, and seasons', () => {
  const metadata = parseSeriesMetadata(seriesHtml);
  assert.deepEqual(metadata.categories.map(category => category.name), ['Animation', 'Hindi']);
  assert.deepEqual(metadata.cast.map(person => person.name), ['Shoya Chiba']);
  assert.equal(metadata.rating, '8.5');
  assert.deepEqual(metadata.seasons.map(season => season.seasonNumber), [1, 2]);
});

test('episode endpoint enriches missing metadata from the matching series page', async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url.pathname + url.search);
    if (url.pathname.startsWith('/episode/')) return new Response(episodeHtml, { status: 200 });
    if (url.pathname === '/s') return new Response(searchHtml, { status: 200 });
    if (url.pathname.startsWith('/series/')) return new Response(seriesHtml, { status: 200 });
    return new Response('Not found', { status: 404 });
  };
  try {
    const response = await episodeHandler(new Request('https://api.example/api/episode?slug=classroom-of-the-elite-4x2'));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.stats.totalServersAvailable, 2);
    assert.equal(body.stats.serversReturned, 2);
    assert.equal(body.stats.castCount, 1);
    assert.equal(body.stats.categoriesCount, 2);
    assert.equal(body.stats.languagesCount, 3);
    assert.equal(body.stats.seasonsCount, 4);
    assert.equal(body.stats.episodesCount, 3);
    assert.equal(body.data.navigation.previousEpisode, '/episode/classroom-of-the-elite-4x1/');
    assert.equal(body.data.navigation.nextEpisode, '/episode/classroom-of-the-elite-4x3/');
    assert.equal(body.data.navigation.seriesPage, '/series/classroom-of-the-elite-hindi-dub/');
    assert.ok(requested.some(path => path.startsWith('/s?q=')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('episode servers resolve embeds against the embed host, not the scraped site', async () => {
  const serverHtml = `<html><head><title>Cool Show 1x1 - Tooniboy</title></head><body>
    <div class="post-thumbnail"><img alt="Cool Show" src="https://img.example/cover.jpg"></div>
    <div class="description">A show.</div>
    <span class="genres"><a href="/category/action">Action</a></span>
    <ul class="cast-lst"><li><a href="/cast/someone">Someone</a></li></ul>
    <div class="seasons"><a data-season="1">Season 1</a></div>
    <ul class="aa-tbs aa-tbs-video">
      <li><a href="#options-1">Server <span>1</span> VidPlay</a></li>
    </ul>
    <div id="options-1" class="video"><iframe data-src="https://embed.example/e/1?tok=a&#038;lang=en"></iframe></div>
    <ul><li><article class="episode-card">
      <img alt="Cool Show 1x1" src="https://img.example/e1.jpg"><span>1x1</span><h5>S 1 | E 1</h5>
      <a href="/episode/cool-show-1x1/">View</a>
    </article></li></ul>
  </body></html>`;
  const embedHtml = `<html><body><iframe src="https://cdn.example/master.m3u8"></iframe></body></html>`;

  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url.host + url.pathname + url.search);
    if (url.host === 'embed.example') return new Response(embedHtml, { status: 200 });
    if (url.pathname.startsWith('/episode/')) return new Response(serverHtml, { status: 200 });
    return new Response('Not found', { status: 404 });
  };
  try {
    const response = await episodeHandler(new Request('https://api.example/api/episode?slug=cool-show-1x1'));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.stats.totalServersAvailable, 1);

    // The iframe src is entity-decoded and the server src is the resolved
    // playable stream, not the wrapper page.
    assert.equal(body.data.servers[0].originalSrc, 'https://embed.example/e/1?tok=a&lang=en');
    assert.equal(body.data.servers[0].src, 'https://cdn.example/master.m3u8');
    // Direct media → the frontend hands streamUrl to hls.js.
    assert.equal(body.data.servers[0].playback, 'stream');
    // streamUrl routes players through the CORS media proxy for HLS playback,
    // carrying the embed page as Referer (hotlink-protected hosts require it).
    assert.equal(
      body.data.servers[0].streamUrl,
      `https://api.example/api/stream?url=${encodeURIComponent('https://cdn.example/master.m3u8')}` +
      `&referer=${encodeURIComponent('https://embed.example/e/1?tok=a&lang=en')}`
    );

    // Regression guard: the handler used to call the *scraped site's*
    // /api/embed (tooniboy.xyz), which does not exist — resolution always
    // failed and players got the raw wrapper URL.
    assert.ok(!requested.some(entry => entry.includes('/api/embed')));
    assert.ok(requested.some(entry => entry.startsWith('embed.example/')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Real pages from the source site ship player iframes in two shapes that the
// original `#options-N`-only parser ignored, so the API reported no playable
// servers (or fell back to download links) and the frontend showed a blank
// player.
const tabbedPlayerHtml = `<html><body>
  <section class="section player">
    <div class="player-box"><iframe src="https://ravok.buzz/video/438124b4c06f3a5caffab2c07863b617"
      frameborder="0" allow="encrypted-media" allowfullscreen loading="eager"></iframe></div>
    <div class="player-box"><iframe data-src="https://vidstreaming.xyz/v/gbn1h0N2Ln05/"
      frameborder="0" allowfullscreen loading="lazy"></iframe></div>
    <div class="player-box"><iframe data-src="https://vidstreaming.xyz/v/ThIvpQwHkB9j/"
      frameborder="0" allowfullscreen loading="lazy"></iframe></div>
    <div class="widget"><iframe src="https://www.facebook.com/plugins/like.php?href=x"></iframe></div>
  </section>
  <div class="server-list">
    <span tab="ln0" class="btn rtg active">Play</span>
    <span tab="ln1" class="btn rtg">Vidstream</span>
    <span tab="ln2" class="btn rtg">Vidstream 2</span>
  </div>
</body></html>`;

test('iframe servers pair lazy player iframes with tab switchers', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('nope', { status: 404 });
  try {
    const servers = await scrapeIframeServers(tabbedPlayerHtml, 'https://tooniboy.xyz/episode/transformers-prime-1x1/', 'https://api.example');
    // Social widgets are not players.
    assert.equal(servers.length, 3);
    assert.deepEqual(servers.map(server => server.name), ['Play', 'Vidstream', 'Vidstream 2']);
    assert.deepEqual(servers.map(server => server.originalSrc), [
      'https://ravok.buzz/video/438124b4c06f3a5caffab2c07863b617',
      'https://vidstreaming.xyz/v/gbn1h0N2Ln05/',
      'https://vidstreaming.xyz/v/ThIvpQwHkB9j/',
    ]);
    assert.deepEqual(servers.map(server => server.displayNumber), [1, 2, 3]);
    assert.equal(servers[0].isActive, true);
    assert.equal(servers[1].isActive, false);
    // Hosts that answer 404 are not embeddable — nothing to show the user.
    assert.deepEqual(servers.map(server => server.playback), [null, null, null]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('iframe servers fall back to every player iframe when no server list exists', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('nope', { status: 404 });
  try {
    const html = `<html><body>
      <div><iframe src="https://ravok.buzz/video/abc"></iframe></div>
      <div><iframe data-src="https://vidstreaming.xyz/v/def/"></iframe></div>
    </body></html>`;
    const servers = await scrapeIframeServers(html, 'https://tooniboy.xyz/episode/x-1x1/', 'https://api.example');
    assert.equal(servers.length, 2);
    // Names derive from the embed host when the page provides no labels.
    assert.deepEqual(servers.map(server => server.name), ['Ravok', 'Vidstreaming']);
    assert.equal(servers[1].originalSrc, 'https://vidstreaming.xyz/v/def/');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('iframe servers still resolve download-only pages to download links', async () => {
  const servers = await scrapeIframeServers(episodeHtml, 'https://tooniboy.xyz/episode/x-4x2/', 'https://api.example');
  assert.deepEqual(servers, []);
});

test('runtime-only player pages are marked for iframe playback, parked hosts are not', async () => {
  const html = `<html><body>
    <div><iframe src="https://ravok.example/video/abc"></iframe></div>
    <div><iframe data-src="https://gone.example/v/def/"></iframe></div>
  </body></html>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    // ravok.example serves a real player page (no static media);
    // gone.example is offline.
    if (url.host === 'ravok.example') return new Response('<html><body>player</body></html>', { status: 200 });
    return new Response('nope', { status: 404 });
  };
  try {
    const servers = await scrapeIframeServers(html, 'https://tooniboy.xyz/episode/x-1x1/', 'https://api.example');
    assert.deepEqual(servers.map(server => server.playback), ['iframe', null]);
    assert.equal(servers[0].streamUrl, null);
    assert.equal(servers[0].status, 'no-media');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Some themes list servers as `#options-N` anchors but swap a single shared
// player instead of nesting one iframe per container. Those servers used to be
// returned with an empty src and resolve to 'no-media' — a wall of dead
// servers in the UI. Leftover player iframes are now paired positionally.
test('server list without per-container iframes pairs the shared players in order', async () => {
  const html = `<html><body>
    <ul class="aa-tbs aa-tbs-video">
      <li><a href="#options-1">Ruby</a></li>
      <li><a href="#options-2">SD</a></li>
      <li><a href="#options-3">HD</a></li>
    </ul>
    <div class="player"><iframe data-src="https://embed-a.example/v/1"></iframe></div>
    <div class="player"><iframe data-src="https://embed-b.example/v/2"></iframe></div>
    <div class="player"><iframe data-src="https://embed-c.example/v/3"></iframe></div>
  </body></html>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.includes('/v/')) {
      return new Response('<html><body><script>var src="https://cdn.example/'+url.hostname+'/master.m3u8";</script></body></html>', { status: 200 });
    }
    return new Response('nope', { status: 404 });
  };
  try {
    const servers = await scrapeIframeServers(html, 'https://tooniboy.xyz/episode/x-1x1/', 'https://api.example');
    assert.deepEqual(servers.map(server => server.name), ['Ruby', 'SD', 'HD']);
    assert.deepEqual(servers.map(server => server.originalSrc), [
      'https://embed-a.example/v/1',
      'https://embed-b.example/v/2',
      'https://embed-c.example/v/3',
    ]);
    // Every server now resolves instead of reporting no-media.
    assert.deepEqual(servers.map(server => server.status), ['resolved', 'resolved', 'resolved']);
    assert.deepEqual(servers.map(server => server.playback), ['stream', 'stream', 'stream']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('server list with no player at all falls back to the download links', async () => {
  const html = `<html><body>
    <ul class="aa-tbs aa-tbs-video">
      <li><a href="#options-1">Server 1 Ruby</a></li>
      <li><a href="#options-2">Server 2 FileSunny</a></li>
    </ul>
  </body></html>`;
  const servers = await scrapeIframeServers(html, 'https://tooniboy.xyz/episode/x-1x1/', 'https://api.example');
  // Nothing playable here; scrapeServers() then uses scrapeDownloadServers().
  assert.deepEqual(servers, []);
});
