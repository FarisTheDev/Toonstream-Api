import test from 'node:test';
import assert from 'node:assert/strict';
import embedHandler from '../api/embed.js';

function mockFetch(htmlByHost) {
  const requested = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    requested.push(url.href);
    const body = htmlByHost[url.host] ?? htmlByHost['*'];
    if (!body) return new Response('Not found', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  return { requested, restore: () => { globalThis.fetch = originalFetch; } };
}

const lazyIframeHtml = `<html><body>
  <iframe data-src="//cdn.example/embed/abc?token=1&#038;lang=en"></iframe>
</body></html>`;

test('resolves lazy, protocol-relative, entity-encoded iframe srcs to absolute URLs', async () => {
  const mock = mockFetch({ 'embed.example': lazyIframeHtml });
  try {
    const response = await embedHandler(new Request(
      'https://api.example/api/embed?url=https%3A%2F%2Fembed.example%2Fw%2Fx&json=1'
    ));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(body.resolved_url, 'https://embed.example/w/x');
    assert.equal(body.result.iframe_src, 'https://cdn.example/embed/abc?token=1&lang=en');
    assert.equal(body.result.redirect_target, 'https://cdn.example/embed/abc?token=1&lang=en');
  } finally {
    mock.restore();
  }
});

test('redirects to the playable target with CORS headers', async () => {
  const mock = mockFetch({ 'embed.example': lazyIframeHtml });
  try {
    const response = await embedHandler(new Request(
      'https://api.example/api/embed?url=https%3A%2F%2Fembed.example%2Fw%2Fx'
    ));
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), 'https://cdn.example/embed/abc?token=1&lang=en');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
  } finally {
    mock.restore();
  }
});

test('falls back to direct media URLs when the page has no iframe', async () => {
  const scriptHtml = `<html><body><script>
    var player = { file: "https:\\/\\/cdn.example\\/video\\/stream.mp4", label: "720p" };
  </script></body></html>`;
  const mock = mockFetch({ 'embed.example': scriptHtml });
  try {
    const response = await embedHandler(new Request(
      'https://api.example/api/embed?url=https%3A%2F%2Fembed.example%2Fw%2Fy&json=1'
    ));
    const body = await response.json();
    assert.equal(body.result.iframe_src, null);
    assert.equal(body.result.video_url, 'https://cdn.example/video/stream.mp4');
    assert.equal(body.result.redirect_target, 'https://cdn.example/video/stream.mp4');
  } finally {
    mock.restore();
  }
});

test('redirects to the original page when resolution finds nothing playable', async () => {
  const mock = mockFetch({ 'embed.example': '<html><body><p>gone</p></body></html>' });
  try {
    const response = await embedHandler(new Request(
      'https://api.example/api/embed?url=https%3A%2F%2Fembed.example%2Fw%2Fz'
    ));
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), 'https://embed.example/w/z');
  } finally {
    mock.restore();
  }
});

test('handles CORS preflight and rejects non-GET methods', async () => {
  const preflight = await embedHandler(new Request('https://api.example/api/embed', { method: 'OPTIONS' }));
  assert.equal(preflight.status, 200);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

  const post = await embedHandler(new Request('https://api.example/api/embed', { method: 'POST' }));
  assert.equal(post.status, 405);
});

test('returns 400 for missing or invalid url parameters', async () => {
  const missing = await embedHandler(new Request('https://api.example/api/embed'));
  assert.equal(missing.status, 400);

  const invalid = await embedHandler(new Request('https://api.example/api/embed?url=not-a-url'));
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /absolute URL/);
});
