#!/usr/bin/env node
/**
 * scripts/smoke.mjs — live end-to-end smoke check for a toon_stream_api
 * deployment. Unit tests use mocked HTML; this runs against the real thing
 * (upstream site, embed hosts, and all) to verify playback data actually
 * resolves.
 *
 *   node scripts/smoke.mjs <base-url> [search-query]
 *   npm run smoke -- https://your-app.vercel.app "one piece"
 *
 * Walks: / → /home → /search → /series listing → /series/:slug →
 * /episode/:slug → /api/embed resolution. Verifies every playable URL the
 * API emits is absolute, and that embed resolution finds real media.
 * Exit code 0 = all checks passed (warnings allowed), 1 = at least one FAIL.
 */

const base = (process.argv[2] || '').replace(/\/+$/, '');
const query = process.argv[3] || 'one piece';

if (!/^https?:\/\//.test(base)) {
  console.error('Usage: node scripts/smoke.mjs <base-url> [search-query]');
  process.exit(2);
}

const results = [];
const record = (status, name, detail = '') => {
  results.push({ status, name, detail });
  console.log(`[${status}] ${name}${detail ? ` — ${detail}` : ''}`);
};

const isAbsolute = (url) => typeof url === 'string' && /^https?:\/\//i.test(url);
const looksLikeMedia = (url) => /\.(?:mp4|m3u8|mkv|webm|mov)(?:$|[?#])/i.test(String(url));

async function get(path, options = {}) {
  const res = await fetch(base + path, {
    ...options,
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', ...(options.headers || {}) },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { res, body, text };
}

function slugFromUrl(url, kind) {
  const match = String(url ?? '').match(new RegExp(`/${kind}/([^/?#]+)`, 'i'));
  return match ? decodeURIComponent(match[1]) : null;
}

function checkAbsoluteUrls(fields, label) {
  const bad = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value == null) continue;
    const urls = Array.isArray(value) ? value : [value];
    for (const url of urls) {
      if (url && !isAbsolute(url)) bad.push(`${key}=${url}`);
    }
  }
  if (bad.length) record('FAIL', `${label}: relative URLs leaked`, bad.join(', '));
  else record('PASS', `${label}: all URLs absolute`);
}

async function main() {
  // 1) Root
  {
    const { body } = await get('/');
    if (body?.success && body.site) record('PASS', 'GET /', body.site.title || 'site meta ok');
    else record('FAIL', 'GET /', 'missing success/site');
  }

  // 2) Home
  {
    const { body } = await get('/home');
    const data = body?.data || {};
    const count = (data.latestEpisodes?.length || 0) + (data.latestSeries?.length || 0) + (data.latestMovies?.length || 0);
    if (body?.success && count > 0) record('PASS', 'GET /home', `${count} cards`);
    else if (body?.success) record('WARN', 'GET /home', 'no cards parsed');
    else record('FAIL', 'GET /home', body?.error || 'request failed');
  }

  // 3) Search
  let seriesUrl = null;
  {
    const { body } = await get(`/search/${encodeURIComponent(query)}`);
    const results = body?.data?.results || [];
    if (body?.success) {
      record(results.length ? 'PASS' : 'WARN', 'GET /search/:query', `${results.length} results for "${query}"`);
      const seriesHit = results.find(item => /\/series\//i.test(item.url || ''));
      if (seriesHit) seriesUrl = seriesHit.url;
    } else {
      record('FAIL', 'GET /search/:query', body?.error || 'request failed');
    }
  }

  // 4) Series listing (also the fallback source for a series slug)
  if (!seriesUrl) {
    const { body } = await get('/series');
    const items = body?.data?.series || [];
    if (body?.success && items.length) {
      record('PASS', 'GET /series', `${items.length} series`);
      seriesUrl = items[0].url;
    } else {
      record('FAIL', 'GET /series', body?.error || 'no series parsed');
    }
  }

  // 5) Series detail → first episode
  let episodeUrl = null;
  let seasonStats = '';
  if (seriesUrl) {
    const slug = slugFromUrl(seriesUrl, 'series');
    const { body } = await get(`/series/${encodeURIComponent(slug)}`);
    const seasons = body?.data?.seasons || [];
    const episodes = seasons.flatMap(season => season.episodes || []);
    seasonStats = `${seasons.length} seasons, ${episodes.length} episodes`;
    if (body?.success && seasons.length) {
      const empty = seasons.filter(season => !(season.episodes || []).length).map(season => season.seasonNumber);
      record('PASS', 'GET /series/:slug', `${slug}: ${seasonStats}`);
      if (empty.length) record('WARN', 'seasons with no parsed episodes', `S${empty.join(', S')}`);
      episodeUrl = episodes[0]?.url || null;
      if (!episodeUrl) record('FAIL', 'episode discovery', 'series has no episode links');
    } else {
      record('FAIL', 'GET /series/:slug', body?.error || 'no seasons parsed');
    }
  } else {
    record('FAIL', 'series discovery', 'no series URL from search or listing');
  }

  // 6) Episode detail → servers
  let serverSrc = null;
  let serverStreamUrl = null;
  if (episodeUrl) {
    const slug = slugFromUrl(episodeUrl, 'episode');
    const { body } = await get(`/episode/${encodeURIComponent(slug)}`);
    const servers = body?.data?.servers || [];
    if (body?.success) {
      record(servers.length ? 'PASS' : 'WARN', 'GET /episode/:slug', `${slug}: ${servers.length} servers`);
      checkAbsoluteUrls(
        Object.fromEntries(servers.map((server, i) => [`servers[${i}].src`, server.src])),
        'episode servers'
      );
      serverSrc = servers[0]?.src || null;
      serverStreamUrl = servers[0]?.streamUrl || null;
    } else {
      record('FAIL', 'GET /episode/:slug', body?.error || 'request failed');
    }
  }

  // 7) Embed resolution — the make-or-break step for playback
  let embedMedia = null;
  {
    let embedUrl = null;
    if (!serverSrc) {
      record('WARN', 'embed resolution', 'no server src to resolve');
    } else if (looksLikeMedia(serverSrc)) {
      record('PASS', 'embed resolution', `server points at direct media: ${serverSrc}`);
    } else if (serverSrc.includes('/api/embed?url=')) {
      embedUrl = serverSrc + (serverSrc.includes('json=1') ? '' : '&json=1');
    } else {
      embedUrl = `${base}/api/embed?url=${encodeURIComponent(serverSrc)}&json=1`;
    }

    if (embedUrl) {
      const { res, body } = await get(embedUrl.replace(base, ''));
      const result = body?.result || {};
      const playable = result.video_url || result.redirect_target;
      embedMedia = result.video_url || null;
      if (body && playable && isAbsolute(playable)) {
        record('PASS', 'embed resolution', `playable → ${playable}`);
      } else {
        record('FAIL', 'embed resolution', body?.error || 'no playable URL found');
      }
      if (body) {
        checkAbsoluteUrls(
          { iframe_src: result.iframe_src, video_url: result.video_url, stream_url: result.stream_url, redirect_target: result.redirect_target, media_urls: result.media_urls },
          'embed result'
        );
      }
      const cors = res.headers.get('access-control-allow-origin');
      record(cors === '*' ? 'PASS' : 'FAIL', 'embed CORS', cors || 'header missing');

      // Direct playback probes: a player fetching the target must get a
      // streamable response (2xx), not an error page.
      const target = result.video_url || result.redirect_target;
      if (target && looksLikeMedia(target)) {
        try {
          const probe = await fetch(target, { method: 'HEAD', signal: AbortSignal.timeout(20_000) });
          record(probe.ok ? 'PASS' : 'WARN', 'media HEAD probe', `HTTP ${probe.status} on ${target}`);
        } catch (error) {
          record('WARN', 'media HEAD probe', error.message);
        }
      }
    }
  }

  // 8) CORS stream proxy — the thing that makes hls.js able to play
  {
    const missing = await get('/api/stream');
    if (missing.res.status === 400) {
      record('PASS', 'stream proxy validation', 'missing url → 400');
    } else {
      record('FAIL', 'stream proxy validation', `expected 400, got ${missing.res.status}`);
    }
    const streamTarget = serverStreamUrl
      ? serverStreamUrl.replace(`${base}/api/stream?url=`, '')
      : null;
    const target = streamTarget ? decodeURIComponent(streamTarget) : (embedMedia || null);
    if (target && looksLikeMedia(target)) {
      try {
        const proxied = await get(`/api/stream?url=${encodeURIComponent(target)}`);
        const cors = proxied.res.headers.get('access-control-allow-origin');
        record(cors === '*' ? 'PASS' : 'FAIL', 'stream proxy CORS', cors || 'header missing');
        if (proxied.res.ok && /\.m3u8(?:$|[?#])/i.test(target)) {
          const rewritten = proxied.text.includes('/api/stream?url=');
          record(rewritten ? 'PASS' : 'WARN', 'stream proxy manifest rewrite', rewritten ? 'URIs routed through proxy' : 'no rewritten URIs found');
        } else if (!proxied.res.ok) {
          record('WARN', 'stream proxy fetch', `HTTP ${proxied.res.status} on upstream media`);
        }
      } catch (error) {
        record('WARN', 'stream proxy fetch', error.message);
      }
    } else {
      record('WARN', 'stream proxy playback', 'no resolved media URL to proxy');
    }
  }

  // Summary
  const counts = { PASS: 0, WARN: 0, FAIL: 0 };
  for (const result of results) counts[result.status] += 1;
  console.log(`\n${counts.PASS} passed, ${counts.WARN} warnings, ${counts.FAIL} failed`);
  process.exitCode = counts.FAIL > 0 ? 1 : 0;
}

main().catch(error => {
  console.error(`smoke check crashed: ${error.message}`);
  process.exitCode = 1;
});
