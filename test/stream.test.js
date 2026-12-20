import test from 'node:test';
import assert from 'node:assert/strict';
import streamHandler, { rewriteManifest, isBlockedHost } from '../api/stream.js';

function mockFetch(responder) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url: url.href, headers: init.headers || {} });
    return responder(url);
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

const PLIST = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:10',
  '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x1234',
  '#EXT-X-MAP:URI="/hls/init.mp4"',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a1",URI="audio/track.m3u8"',
  'seg-1.ts',
  'seg-2.ts?token=abc&x=1',
  'https://cdn2.example/abs/seg-3.ts',
  '//cdn2.example/proto/seg-4.ts',
  '#EXT-X-ENDLIST',
].join('\n');

test('rewrites m3u8 manifests so every URI routes through /api/stream with CORS', async () => {
  const mock = mockFetch(() => new Response(PLIST, {
    status: 200,
    headers: { 'content-type': 'application/vnd.apple.mpegurl' },
  }));
  try {
    const target = 'https://cdn.example/hls/master.m3u8?t=1&s=2';
    const response = await streamHandler(new Request(
      `https://api.example/api/stream?url=${encodeURIComponent(target)}`
    ));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.match(response.headers.get('content-type'), /mpegurl/);

    const body = await response.text();
    const wrap = abs => `https://api.example/api/stream?url=${encodeURIComponent(abs)}`;
    // Plain URI lines (relative, query-carrying, absolute, protocol-relative).
    assert.ok(body.includes(wrap('https://cdn.example/hls/seg-1.ts')), 'relative segment wrapped');
    assert.ok(body.includes(wrap('https://cdn.example/hls/seg-2.ts?token=abc&x=1')), 'segment query preserved');
    assert.ok(body.includes(wrap('https://cdn2.example/abs/seg-3.ts')), 'absolute segment wrapped');
    assert.ok(body.includes(wrap('https://cdn2.example/proto/seg-4.ts')), 'protocol-relative segment wrapped');
    // URI="…" attributes: key, init map, audio rendition.
    assert.ok(body.includes(`URI="${wrap('https://cdn.example/hls/key.bin')}"`), 'key URI wrapped');
    assert.ok(body.includes(`URI="${wrap('https://cdn.example/hls/init.mp4')}"`), 'MAP URI wrapped');
    assert.ok(body.includes(`URI="${wrap('https://cdn.example/hls/audio/track.m3u8')}"`), 'MEDIA URI wrapped');
    // Tags and structure untouched.
    assert.ok(body.startsWith('#EXTM3U'));
    assert.ok(body.includes('#EXT-X-KEY:METHOD=AES-128,'));
    assert.ok(body.includes('IV=0x1234'));
  } finally {
    mock.restore();
  }
});

test('passes media bytes through with CORS and forwards Range headers', async () => {
  const mock = mockFetch(() => new Response('videobytes', {
    status: 206,
    headers: {
      'content-type': 'video/mp4',
      'content-range': 'bytes 0-9/100',
      'accept-ranges': 'bytes',
    },
  }));
  try {
    const target = 'https://cdn.example/video/file.mp4?tok=x';
    const response = await streamHandler(new Request(
      `https://api.example/api/stream?url=${encodeURIComponent(target)}`,
      { headers: { range: 'bytes=0-9' } }
    ));
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.equal(response.headers.get('content-range'), 'bytes 0-9/100');
    assert.equal(await response.text(), 'videobytes');
    // Range reached the upstream request.
    assert.equal(mock.calls[0].headers.Range, 'bytes=0-9');
  } finally {
    mock.restore();
  }
});

test('rejects SSRF targets: loopback, private, link-local, and metadata hosts', async () => {
  const mock = mockFetch(() => new Response('should-not-happen'));
  try {
    for (const bad of [
      'http://127.0.0.1/x.m3u8',
      'http://localhost:3000/stream.m3u8',
      'http://10.0.0.5/hls/master.m3u8',
      'http://192.168.1.10/master.m3u8',
      'http://169.254.169.254/latest/meta-data.m3u8',
      'http://[::1]/master.m3u8',
    ]) {
      const response = await streamHandler(new Request(
        `https://api.example/api/stream?url=${encodeURIComponent(bad)}`
      ));
      assert.equal(response.status, 400, `expected 400 for ${bad}`);
      const body = await response.json();
      assert.equal(body.success, false);
    }
    assert.equal(mock.calls.length, 0, 'no upstream fetch for blocked hosts');
  } finally {
    mock.restore();
  }
});

test('rejects non-media URLs and missing/invalid url parameters', async () => {
  const mock = mockFetch(() => new Response('should-not-happen'));
  try {
    // Not a media resource — this is not an open proxy.
    const notMedia = await streamHandler(new Request(
      `https://api.example/api/stream?url=${encodeURIComponent('https://example.com/page.html')}`
    ));
    assert.equal(notMedia.status, 400);
    // Missing url.
    const missing = await streamHandler(new Request('https://api.example/api/stream'));
    assert.equal(missing.status, 400);
    // Not parseable as a URL at all.
    const invalid = await streamHandler(new Request('https://api.example/api/stream?url=not-a-url'));
    assert.equal(invalid.status, 400);
    assert.equal(mock.calls.length, 0);
  } finally {
    mock.restore();
  }
});

test('answers OPTIONS preflight with CORS headers', async () => {
  const response = await streamHandler(new Request('https://api.example/api/stream', { method: 'OPTIONS' }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
});

test('rewriteManifest keeps structure and blocked-host guard works', () => {
  const out = rewriteManifest('#EXTM3U\n#EXT-X-ENDLIST', 'https://cdn.example/hls/master.m3u8', 'https://api.example');
  assert.equal(out, '#EXTM3U\n#EXT-X-ENDLIST');
  assert.ok(isBlockedHost('127.0.0.1'));
  assert.ok(isBlockedHost('::1'));
  assert.ok(isBlockedHost('fd00::1'));
  assert.ok(isBlockedHost('fe80::1'));
  assert.ok(!isBlockedHost('cdn.example'));
  assert.ok(!isBlockedHost('8.8.8.8'));
});

/* ── Anti-hotlink / anti-bot behaviour ──────────────────────────── */

test('forwards referer and cookie parameters with video Sec-Fetch context', async () => {
  const mock = mockFetch(() => new Response('videobytes', {
    status: 200,
    headers: { 'content-type': 'video/mp4' },
  }));
  try {
    const target = 'https://cdn.example/video/file.mp4';
    const response = await streamHandler(new Request(
      `https://api.example/api/stream?url=${encodeURIComponent(target)}` +
      `&referer=${encodeURIComponent('https://embed.example/e/1')}` +
      `&cookie=${encodeURIComponent('tok=abc')}`
    ));
    assert.equal(response.status, 200);
    const headers = mock.calls[0].headers;
    assert.equal(headers.Referer, 'https://embed.example/e/1');
    assert.equal(headers.Cookie, 'tok=abc');
    assert.equal(headers['Sec-Fetch-Dest'], 'video');
    assert.equal(headers['Sec-Fetch-Site'], 'cross-site');
  } finally {
    mock.restore();
  }
});

test('retries a blocked request with same-origin Referer, Origin and challenge cookies', async () => {
  let hits = 0;
  const mock = mockFetch(() => {
    hits += 1;
    if (hits === 1) {
      return new Response('<html><head><title>Just a moment...</title></head><body>cf-chl-test</body></html>', {
        status: 403,
        headers: { 'content-type': 'text/html', 'server': 'cloudflare', 'set-cookie': '__cf_bm=xyz; Path=/' },
      });
    }
    return new Response('videobytes', { status: 200, headers: { 'content-type': 'video/mp4' } });
  });
  try {
    const target = 'https://cdn.example/video/file.mp4';
    const response = await streamHandler(new Request(
      `https://api.example/api/stream?url=${encodeURIComponent(target)}`
    ));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'videobytes');
    assert.equal(mock.calls.length, 2, 'exactly one bypass retry');
    const retry = mock.calls[1].headers;
    assert.equal(retry.Referer, 'https://cdn.example/');
    assert.equal(retry.Origin, 'https://cdn.example');
    assert.match(retry.Cookie || '', /__cf_bm=xyz/);
    assert.equal(retry['Sec-Fetch-Site'], 'same-origin');
  } finally {
    mock.restore();
  }
});

test('answers hard anti-bot blocks with a structured error, not challenge HTML', async () => {
  const mock = mockFetch(() => new Response(
    '<html><head><title>Just a moment...</title></head><body><div id="cf-chl-test"></div></body></html>',
    { status: 403, headers: { 'content-type': 'text/html', 'server': 'cloudflare' } },
  ));
  try {
    const target = 'https://cdn.example/hls/master.m3u8';
    const response = await streamHandler(new Request(
      `https://api.example/api/stream?url=${encodeURIComponent(target)}`
    ));
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.equal(body.success, false);
    assert.equal(body.status, 'blocked');
    assert.equal(body.blockedBy, 'cloudflare');
    assert.equal(body.upstreamStatus, 403);
    assert.match(body.error, /referer=/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(mock.calls.length, 2, 'one bypass retry was attempted');
  } finally {
    mock.restore();
  }
});

test('passes ordinary media errors through untouched (no false blocks)', async () => {
  const mock = mockFetch(() => new Response('expired', {
    status: 403,
    headers: { 'content-type': 'video/mp4' },
  }));
  try {
    const target = 'https://cdn.example/video/gone.mp4';
    const response = await streamHandler(new Request(
      `https://api.example/api/stream?url=${encodeURIComponent(target)}`
    ));
    // Media-shaped 403 (expired token etc.) is passthrough, not a bot wall.
    assert.equal(response.status, 403);
    assert.equal(await response.text(), 'expired');
    assert.equal(mock.calls.length, 1, 'no retry for non-challenge errors');
  } finally {
    mock.restore();
  }
});
