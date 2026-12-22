/**
 * test/site.test.js — the single-file frontend (site/index.html).
 *
 * The site deliberately has no build step, so there is nothing to import: the
 * module script is pulled out of the HTML, the DOM is stubbed, and the playback
 * engine is imported as a data: URL module. These tests pin down the promise the
 * player makes — *every* server the API returns gets something mountable on
 * screen, plus a way out of a host that refuses to play.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../site/index.html', import.meta.url), 'utf8');

const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
if (!script) throw new Error('site/index.html has no <script type="module"> block');

// Drop the DOM wiring at the bottom; everything above it is the engine.
const engine = script.slice(0, script.indexOf('/* -------------------------------- wiring --'));

const stubs = `
const stubEl = () => ({
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  addEventListener() {}, setAttribute() {}, getAttribute() { return null; },
  querySelector() { return stubEl(); }, querySelectorAll() { return []; },
  style: {}, dataset: {}, innerHTML: '', textContent: '', value: '', append() {}, remove() {},
});
globalThis.document = {
  getElementById: () => stubEl(), querySelector: () => stubEl(), querySelectorAll: () => [],
  addEventListener() {}, createElement: () => stubEl(), head: { append() {} }, body: stubEl(),
};
globalThis.window = { addEventListener() {}, scrollTo() {}, Hls: null };
globalThis.location = { origin: 'https://toonsworld.pages.dev', protocol: 'https:', hash: '', href: '' };
const __store = new Map();
// __noStorage reproduces file:// / private-mode engines, where touching
// localStorage throws outright.
globalThis.localStorage = {
  getItem: (k) => {
    if (globalThis.__noStorage) throw new Error('localStorage is not available for opaque origins');
    return __store.has(k) ? __store.get(k) : null;
  },
  setItem: (k, v) => {
    if (globalThis.__noStorage) throw new Error('localStorage is not available for opaque origins');
    __store.set(k, String(v));
  },
  removeItem: (k) => {
    if (globalThis.__noStorage) throw new Error('localStorage is not available for opaque origins');
    __store.delete(k);
  },
};
`;

const exported = ['serverKind', 'canEmbed', 'rankServers', 'serverLabel', 'playerMarkup',
  'serverBarMarkup', 'movieServers', 'noteServer', 'hostOf', 'store',
  'setDeadHosts', 'isDeadHost', 'loadDeadHosts'];
const source = `${stubs}${engine}\nexport { ${exported.join(', ')} };\n`;
const site = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

/* Real payload from GET /api/episode?slug=lupin-the-3rd-4x9 (fields trimmed). */
const episodePayload = [
  { name: 'Ruby', playback: 'iframe', status: 'no-media', src: 'https://rubystm.com/e/50turbw9ljz0.html', streamUrl: null },
  { name: 'SD', playback: 'iframe', status: 'no-media', src: 'https://filesforever.link/embed/pp183ql', streamUrl: null },
  { name: 'HD', playback: 'iframe', status: 'no-media', src: 'https://filesforever.link/embed/cb8kfgo', streamUrl: null },
  { name: 'FHD', playback: 'iframe', status: 'no-media', src: 'https://filesforever.link/embed/keqgpz9', streamUrl: null },
  { name: 'filesunny', playback: 'iframe', status: 'no-media', src: 'https://filesunny-play.com/pqk3', streamUrl: null },
  { name: 'Moly', playback: 'stream', status: 'resolved', src: 'https://prx-1560-ant-t.vmpx.online/hls2/03/03172/jahrtx11gc4n_n/master.m3u8?t=x',
    streamUrl: 'https://toonstreamapi-six.vercel.app/api/stream?url=https%3A%2F%2Fprx-1560-ant-t.vmpx.online%2Fhls2%2F03%2F03172%2Fjahrtx11gc4n_n%2Fmaster.m3u8&referer=https%3A%2F%2Fvidmoly.net%2Fembed-jahrtx11gc4n.html' },
  { name: 'Short', playback: 'iframe', status: 'no-media', src: 'https://player.abyssplayer.com/K8R6OOjS7', streamUrl: null },
  { name: 'Play', playback: 'iframe', status: 'no-media', src: 'https://ravok.buzz/video/c841b23266e204fc9271733469516275', streamUrl: null },
  { name: 'voe', playback: 'iframe', status: 'no-media', src: 'https://voe.sx/e/viobegrcinyx', streamUrl: null },
  { name: 'vidara', playback: 'iframe', status: 'no-media', src: 'https://vidara.to/e/51wkIIsXGCgAn', streamUrl: null },
];

test('every server in a real episode payload is mountable', () => {
  const ranked = site.rankServers(episodePayload);
  assert.equal(ranked.length, 10);
  assert.equal(ranked.filter(site.canEmbed).length, 10, 'a server the API marked no-media still embeds');

  for (const server of ranked) {
    const markup = site.playerMarkup(server);
    assert.match(markup, /id="frameEl"|<video id="videoEl"/, `${server.name} must mount a player`);
  }
});

test('a resolved stream is preferred over embeds', () => {
  assert.equal(site.rankServers(episodePayload)[0].name, 'Moly');
});

test('every mounted player offers a way out', () => {
  for (const server of site.rankServers(episodePayload)) {
    const markup = site.playerMarkup(server);
    assert.match(markup, /data-act="next"/, `${server.name} needs the next-server control`);
    assert.match(markup, /Open in new tab/, `${server.name} needs the open-in-new-tab link`);
  }
});

test('embeds are not sandboxed and allow fullscreen', () => {
  const markup = site.playerMarkup(episodePayload[0]);
  assert.doesNotMatch(markup, /sandbox=/, 'sandbox breaks host players');
  assert.match(markup, /allowfullscreen/);
  assert.match(markup, /allow="autoplay; fullscreen/);
});

test('odd server shapes still render something instead of an empty box', () => {
  const odd = [
    { name: 'NullPlayback', playback: null, src: 'https://example.com/e/1', streamUrl: null },
    { name: 'NoSrc', playback: 'iframe', src: null, streamUrl: null },
    { name: 'StreamNoUrl', playback: 'stream', streamUrl: null, src: 'https://example.com/watch' },
    { name: 'Download', playback: 'download', src: 'https://example.com/file.mkv', streamUrl: null },
    { name: 'Empty', playback: null, src: null, streamUrl: null },
  ];
  for (const server of odd) {
    const markup = site.playerMarkup(server);
    assert.ok(markup.length > 20, `${server.name} must render`);
    assert.match(markup, /player-shell/, `${server.name} must keep the player box`);
  }
  assert.equal(site.serverKind(odd[0]), 'iframe', 'a bare src is embeddable even with null playback');
  assert.equal(site.serverKind(odd[3]), 'download');
  assert.equal(site.serverKind(odd[4]), 'none');
});

test('the server bar lists every server and flags the dead ones', () => {
  const list = [
    { name: 'A', playback: 'iframe', src: 'https://a.example/e/1' },
    { name: 'B', playback: null, src: null },
  ];
  const bar = site.serverBarMarkup(list, list[0]);
  assert.equal((bar.match(/class="srv/g) || []).length, 2);
  assert.match(bar, /srv active/);
  assert.match(bar, /dead/, 'a server with no player is dimmed, not hidden');
});

test('movie servers get their host names and language tabs joined in', () => {
  const servers = site.movieServers({
    videoOptions: {
      languages: [{ language: 'Fan Hindi', tabId: 'ln0' }, { language: 'Hindi-Eng', tabId: 'ln1' }],
      servers: [
        { languageId: 'ln0', servers: [{ serverNumber: '1', serverName: 'Ruby', targetId: 'options-0' }] },
        { languageId: 'ln1', servers: [{ serverNumber: '5', serverName: 'Play', targetId: 'options-4' }] },
      ],
      iframes: [
        { optionId: 'options-0', originalSrc: 'https://rubystm.com/e/ul0caermo02n.html',
          src: 'https://toonstreamapi-six.vercel.app/api/embed?url=https%3A%2F%2Frubystm.com%2Fe%2Ful0caermo02n.html' },
        { optionId: 'options-4', originalSrc: 'https://ravok.buzz/video/408e9a2230d37f5dc50fe7c5a03322c1',
          src: 'https://toonstreamapi-six.vercel.app/api/embed?url=https%3A%2F%2Fravok.buzz%2Fvideo%2F408e9a' },
      ],
    },
  });
  assert.deepEqual(servers.map((s) => s.name), ['Ruby', 'Play']);
  assert.deepEqual(servers.map((s) => s.language), ['Fan Hindi', 'Hindi-Eng']);
  assert.ok(servers.every(site.canEmbed));
});

test('a host that refused before sinks below the ones that worked', () => {
  const list = [
    { name: 'Ruby', playback: 'iframe', src: 'https://rubystm.com/e/aaa.html' },
    { name: 'HD', playback: 'iframe', src: 'https://filesforever.link/embed/bbb' },
    { name: 'Short', playback: 'iframe', src: 'https://player.abyssplayer.com/ccc' },
  ];
  assert.deepEqual(site.rankServers(list).map((s) => s.name), ['Ruby', 'HD', 'Short']);

  site.noteServer('rubystm.com', false);
  site.noteServer('rubystm.com', false);
  assert.deepEqual(site.rankServers(list).map((s) => s.name), ['HD', 'Short', 'Ruby'],
    'a failing host is tried last next time');

  // A proven embed still loses to a real stream.
  site.noteServer('filesforever.link', true);
  const mixed = site.rankServers([
    { name: 'HD', playback: 'iframe', src: 'https://filesforever.link/embed/bbb' },
    { name: 'Moly', playback: 'stream', streamUrl: 'https://api/api/stream?url=x', src: 'https://vidmoly.net/e' },
  ]);
  assert.equal(mixed[0].name, 'Moly');
});

test('a host the API could not reach is tried after one it could', () => {
  const ranked = site.rankServers([
    { name: 'Vidstream', playback: null, status: 'unreachable', src: 'https://vidstreaming.xyz/v/1/' },
    { name: 'Play', playback: 'iframe', status: 'no-media', src: 'https://ravok.buzz/video/1' },
  ]);
  assert.deepEqual(ranked.map((s) => s.name), ['Play', 'Vidstream']);
});

test('a host the browser check proved dead is tried last, and still pickable', () => {
  const list = [
    { name: 'Play', playback: 'iframe', src: 'https://ravok.buzz/video/1' },
    { name: 'Ruby', playback: 'iframe', src: 'https://rubystm.com/e/aaa.html' },
  ];
  assert.deepEqual(site.rankServers(list).map((s) => s.name), ['Play', 'Ruby']);

  site.setDeadHosts({ hosts: { 'ravok.buzz': { verdict: 'dead', reason: 'HTTP 500' } } });
  assert.equal(site.isDeadHost('ravok.buzz'), true);
  assert.equal(site.isDeadHost('RAVOK.BUZZ'), true, 'matching is case-insensitive');
  assert.equal(site.isDeadHost('rubystm.com'), false);

  const ranked = site.rankServers(list);
  assert.deepEqual(ranked.map((s) => s.name), ['Ruby', 'Play'], 'a verified-dead host sinks');
  assert.equal(ranked.length, 2, 'it is demoted, never hidden — another network may play it');
  assert.match(site.playerMarkup(ranked[1]), /id="frameEl"/);

  site.setDeadHosts({ hosts: {} });
});

test('a dead host loses to a host that merely failed here once', () => {
  // Two different kinds of doubt: "this visitor saw it fail" is local,
  // "a browser never got it to play" was measured. Measured wins.
  site.noteServer('filesforever.link', false);
  site.setDeadHosts({ hosts: { 'rubystm.com': { verdict: 'dead' } } });
  const ranked = site.rankServers([
    { name: 'Ruby', playback: 'iframe', src: 'https://rubystm.com/e/aaa.html' },
    { name: 'HD', playback: 'iframe', src: 'https://filesforever.link/embed/bbb' },
  ]);
  assert.deepEqual(ranked.map((s) => s.name), ['HD', 'Ruby']);
  site.setDeadHosts({ hosts: {} });
});

test('connection failures are your network, not the host, so they never demote', () => {
  site.setDeadHosts({ hosts: {
    'vidstreaming.xyz': { verdict: 'network', reason: 'connect timeout' },
    'vidara.to': { verdict: 'dead', reason: 'HTTP 500' },
  } });
  assert.equal(site.isDeadHost('vidstreaming.xyz'), false, 'a reset here is not evidence about the host');
  assert.equal(site.isDeadHost('vidara.to'), true);
  site.setDeadHosts({ hosts: {} });
});

test('the site works when dead-hosts.json is missing or broken', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error('ENOENT: file:// has no dead-hosts.json'); };
    assert.equal((await site.loadDeadHosts()).size, 0, 'a missing list degrades to "no penalties", never to an error');

    globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });
    assert.equal((await site.loadDeadHosts()).size, 0);

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ hosts: { 'voe.sx': { verdict: 'dead' } } }) });
    assert.equal((await site.loadDeadHosts()).has('voe.sx'), true);
  } finally {
    globalThis.fetch = realFetch;
    site.setDeadHosts({ hosts: {} });
  }
});

test('a browser that refuses storage cannot break the player', () => {
  // site/index.html is opened as file:// by many people; Chrome-like engines
  // allow storage there but some webviews and jsdom throw on the access.
  globalThis.__noStorage = true;
  try {
    assert.equal(site.store.get('tw:progress'), null);
    assert.deepEqual(site.store.json('tw:serverScore', {}), {});
    assert.equal(site.store.set('tw:progress', '{"a":1}'), false);
    assert.doesNotThrow(() => site.noteServer('rubystm.com', true));
    assert.doesNotThrow(() => site.rankServers([{ name: 'A', playback: 'iframe', src: 'https://a.example/e/1' }]));
  } finally {
    globalThis.__noStorage = false;
  }
});
