import test from 'node:test';
import assert from 'node:assert/strict';
import episodeHandler, {
  parseSeriesMetadata,
  scrapeDownloadServers,
  scrapeEpisodes,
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
