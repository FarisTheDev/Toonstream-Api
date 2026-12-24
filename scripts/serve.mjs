#!/usr/bin/env node
/**
 * scripts/serve.mjs — run the whole ToonStream API locally without Vercel.
 *
 * Routes requests exactly like vercel.json (pretty paths → api/*.js Edge
 * handlers). Handlers are plain (Request) => Response functions, so Node's
 * built-in fetch types work directly.
 *
 *   node scripts/serve.mjs          # listens on 0.0.0.0:$PORT (default 3000)
 *
 * Then point the smoke checker at it:
 *   node scripts/smoke.mjs http://localhost:3000
 */

import { createServer } from 'node:http';

const API_FILES = new Set([
  'anime', 'cast', 'catalog', 'category', 'embed', 'episode', 'extra', 'hindi', 'home', 'index',
  'letter', 'movies', 'movies_page', 'proxy', 's_movies', 'scrape', 'search',
  'series', 'series_page',
]);

const set = (entries, key, value) => {
  const next = entries.filter(([k]) => k !== key);
  next.push([key, value]);
  return next;
};

// Mirrors the rewrites in vercel.json — order matters (specific before broad).
const ROUTES = [
  [/^\/$/,                                'index',       () => []],
  [/^\/home\/?$/,                         'home',        () => []],
  [/^\/search\/([^/]+)\/?$/,              'search',      (m, q) => set(q, 'q', decodeURIComponent(m[1]))],
  [/^\/series\/?$/,                       'series_page', () => []],
  [/^\/series\/page\/(\d+)\/?$/,          'series_page', (m, q) => set(q, 'page', m[1])],
  [/^\/series\/([^/]+)\/?$/,              'series',      (m, q) => set(q, 'slug', decodeURIComponent(m[1]))],
  [/^\/episode\/([^/]+)\/?$/,             'episode',     (m, q) => set(q, 'slug', decodeURIComponent(m[1]))],
  [/^\/movies\/?$/,                       'movies_page', () => []],
  [/^\/movies\/page\/(\d+)\/?$/,          'movies_page', (m, q) => set(q, 'page', m[1])],
  [/^\/movies\/([^/]+)\/?$/,              'movies',      (m, q) => set(q, 'path', decodeURIComponent(m[1]))],
  [/^\/letter\/([^/]+)\/page\/(\d+)\/?$/, 'letter',      (m, q) => set(set(q, 'letter', m[1]), 'page', m[2])],
  [/^\/letter\/([^/]+)\/?$/,              'letter',      (m, q) => set(q, 'letter', m[1])],
  [/^\/cast_tv\/([^/]+)\/page\/(\d+)\/?$/, 'cast',       (m, q) => set(set(q, 'cast', m[1]), 'page', m[2])],
  [/^\/cast_tv\/([^/]+)\/?$/,             'cast',        (m, q) => set(q, 'cast', m[1])],
  [/^\/cast\/([^/]+)\/page\/(\d+)\/?$/,   'cast',        (m, q) => set(set(q, 'cast', m[1]), 'page', m[2])],
  [/^\/cast\/([^/]+)\/?$/,                'cast',        (m, q) => set(q, 'cast', m[1])],
  [/^\/category\/(.+)\/page\/(\d+)\/?$/,  'category',    (m, q) => set(set(q, 'path', m[1]), 'page', m[2])],
  [/^\/category\/(.+)\/?$/,               'category',    (m, q) => set(q, 'path', m[1])],
];

const modules = new Map();
async function loadHandler(name) {
  if (!modules.has(name)) {
    modules.set(name, (await import(new URL(`../api/${name}.js`, import.meta.url))).default);
  }
  return modules.get(name);
}

function resolveRoute(url) {
  const path = url.pathname;
  const query = [...url.searchParams.entries()];

  for (const [pattern, name, params] of ROUTES) {
    const match = path.match(pattern);
    if (match) return { name, query: params(match, query) };
  }
  // Direct /api/<file> handlers.
  const apiMatch = path.match(/^\/api\/([a-z_]+)\/?$/i);
  if (apiMatch && API_FILES.has(apiMatch[1].toLowerCase())) {
    return { name: apiMatch[1].toLowerCase(), query };
  }
  // Catch-all → same-origin proxy (verbatim, like vercel.json).
  return { name: 'proxy', query: set(query, 'path', path + url.search) };
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const { name, query } = resolveRoute(url);
    const target = new URL(`http://localhost/api/${name}`);
    for (const [key, value] of query) target.searchParams.append(key, value);

    const handler = await loadHandler(name);
    const request = new Request(target, { method: req.method, headers: req.headers });
    const response = await handler(request);

    const headers = {};
    response.headers.forEach((value, key) => { headers[key] = value; });
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: error.message }));
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, '0.0.0.0', () => {
  console.log(`toon_stream_api listening on http://0.0.0.0:${port}`);
});
