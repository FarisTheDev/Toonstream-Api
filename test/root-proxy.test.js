import test from 'node:test';
import assert from 'node:assert/strict';
import rootHandler from '../api/index.js';
import proxyHandler from '../api/proxy.js';

const rootHtml = `<html><head><title>Tooniboy</title><meta content="A media site &amp; catalogue" name="description"></head>
<body><main><p>Welcome to the site.</p><p>Browse the catalogue.</p>
<h2>Thousands of titles</h2><p>Series and movies are listed here.</p>
<a class="item" href="/?s=Naruto">Naruto</a></main></body></html>`;

test('root endpoint extracts metadata, article content, and suggestions despite attribute-order changes', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(rootHtml, { status: 200, headers: { 'content-type': 'text/html' } });
  try {
    const response = await rootHandler(new Request('https://api.example/'));
    const body = await response.json();
    assert.equal(body.success, true);
    assert.equal(body.site.title, 'Tooniboy');
    assert.equal(body.site.description, 'A media site & catalogue');
    assert.equal(body.homepage.intro.length, 2);
    assert.equal(body.homepage.sections[0].heading, 'Thousands of titles');
    assert.deepEqual(body.suggestions, [{ title: 'Naruto', url: '/?s=Naruto' }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy rejects absolute URLs outside the configured site', async () => {
  const response = await proxyHandler(new Request('https://api.example/api/proxy?path=https%3A%2F%2Fevil.example%2F'));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /configured site/);
});
