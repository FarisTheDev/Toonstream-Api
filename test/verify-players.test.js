/**
 * test/verify-players.test.js — the judgement calls in
 * scripts/verify-players.mjs. The browser half needs a real Chrome and a real
 * network, so what is pinned here is the part that decides what to *believe*:
 * which request proves playback, and which failures are the host's fault
 * rather than this network's.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const {
  MEDIA_RE, HINT_RE, classifyHttp, deadList, isHttpFailure, playWithPuppeteer,
} = await import('../scripts/verify-players.mjs');

const media = (url) => MEDIA_RE.test(url);
const hints = (html) => HINT_RE.test(html);

test('a media request is proof of playback, a page is not', () => {
  assert.ok(media('https://cdn.example/hls2/03/03172/jahrtx11gc4n_n/master.m3u8?t=1'));
  assert.ok(media('https://cdn.example/video/file.mp4'));
  assert.ok(media('https://cdn.example/hls/seg-00012.ts'));
  assert.ok(media('https://cdn.example/stream/720p/seg1.aac'));
  assert.ok(media('https://www.youtube.com/embed/x?mimeType=video/mp4'));
  assert.equal(media('https://cdn.example/index.html'), false);
  assert.equal(media('https://cdn.example/assets/main.ts'), false, 'a TypeScript bundle is not a video segment');
  assert.equal(media('https://cdn.example/style.css'), false);
});

test('markup hints catch a page that knows where its media is', () => {
  assert.ok(hints('<script>jwplayer("p").setup({file:"https://x/master.m3u8"})</script>'));
  assert.ok(hints('<video src="https://x/a.mp4"></video>'));
  assert.equal(hints('<h1>This video has been removed</h1>'), false);
});

test('an HTTP answer is only the host\'s fault when it is about the video', () => {
  assert.equal(classifyHttp(404), 'gone');
  assert.equal(classifyHttp(410), 'gone');
  assert.equal(classifyHttp(500), 'error');
  assert.equal(classifyHttp(502), 'error');
  // A wall aimed at a datacenter IP says nothing about whether a person can watch.
  assert.equal(classifyHttp(403), 'blocked');
  assert.equal(classifyHttp(401), 'blocked');
  assert.equal(classifyHttp(429), 'blocked');
  assert.equal(classifyHttp(451), 'blocked');
  assert.equal(classifyHttp(503), 'blocked');
  assert.ok(isHttpFailure('http-500'));
  assert.equal(isHttpFailure('net-error'), false);
});

const row = (host, verdict, ok = false) => ({ host, verdict, ok });

test('dead-hosts only records evidence the host produced', () => {
  const hosts = deadList([
    row('dead.example', 'http-500'),
    row('gone.example', 'http-404'),
    row('wall.example', 'http-403'),
    row('offline.example', 'net-error'),
    row('quiet.example', 'html-no-media'),
    row('empty.example', 'empty-page'),
    row('fine.example', 'playing', true),
    row('mixed.example', 'http-500'),
    row('mixed.example', 'playing', true),
  ]);

  assert.deepEqual(Object.keys(hosts).sort(), ['dead.example', 'empty.example', 'gone.example']);
  assert.equal(hosts['dead.example'].verdict, 'dead');
  assert.match(hosts['dead.example'].reason, /HTTP 500/);
  assert.equal(hosts['empty.example'].verdict, 'dead');
  assert.equal(hosts['wall.example'], undefined, 'an anti-bot wall is not a dead host');
  assert.equal(hosts['offline.example'], undefined, 'a reset here is not a dead host');
});

test('a browser that fetched no media is demoted, but only as unproven', () => {
  const hosts = deadList([row('opaque.example', 'no-media'), row('opaque.example', 'no-media')]);
  assert.equal(hosts['opaque.example'].verdict, 'suspect');
  assert.match(hosts['opaque.example'].reason, /no media/);
});

test('one host that plays is never written off because another check failed', () => {
  const hosts = deadList([row('sometimes.example', 'http-500'), row('sometimes.example', 'playing', true)]);
  assert.deepEqual(hosts, {});
});

/* The browser half, driven through a fake page: the branches that decide a
 * verdict are exactly the ones that were never exercised by hand. */
function fakeBrowser({ status = 200, navError = null, media = [], readyState = 0 } = {}) {
  const page = {
    handlers: {},
    async setViewport() {},
    on(event, handler) { (this.handlers[event] ||= []).push(handler); },
    async goto() {
      for (const url of media) {
        for (const handler of this.handlers.request || []) {
          handler({ url: () => url, resourceType: () => 'xhr', isNavigationRequest: () => false });
        }
      }
      if (navError) throw new Error(navError);
      return { status: () => status };
    },
    async isClosed() { return false; },
    async evaluate() { return readyState; },
    async screenshot() {},
    async close() {},
  };
  return { browser: { newPage: async () => page }, page };
}

test('the browser backend calls it playing only when media was requested', async () => {
  const shot = '/tmp/verify-test-shot.png';
  const server = { name: 'Play', src: 'https://ravok.buzz/video/1', playback: 'iframe' };

  const played = await playWithPuppeteer(fakeBrowser({ media: ['https://cdn/hls/seg-1.ts'] }).browser, server, shot, 50);
  assert.equal(played.verdict, 'playing');
  assert.equal(played.proof, true);

  const shell = await playWithPuppeteer(fakeBrowser({ status: 200 }).browser, server, shot, 50);
  assert.equal(shell.verdict, 'no-media', 'a loaded page that never fetched video is not proof');

  const broken = await playWithPuppeteer(fakeBrowser({ status: 500 }).browser, server, shot, 50);
  assert.equal(broken.verdict, 'http-500');

  const offline = await playWithPuppeteer(fakeBrowser({ navError: 'net::ERR_CONNECTION_TIMED_OUT' }).browser, server, shot, 50);
  assert.equal(offline.verdict, 'net-error');

  const readyV = await playWithPuppeteer(fakeBrowser({ readyState: 4 }).browser, server, shot, 50);
  assert.equal(readyV.verdict, 'playing', 'a same-origin <video> that has data counts too');
});
