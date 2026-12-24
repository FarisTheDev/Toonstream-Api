#!/usr/bin/env node
/**
 * scripts/verify-hindi.mjs — does the Hindi source actually play, from HERE?
 *
 * `verify:players` drives a browser at Tooniboy embeds. This one answers a
 * narrower and blunter question about AnimeSalt: for these episodes, can the
 * machine that will run the API (a) reach animesalt.cx, (b) get a source out of
 * the CDN, and (c) fetch the first bytes of the manifest it was handed?
 *
 * The API's own IP is what matters, because AnimeSalt signs the manifest
 * against the caller's address. If step (c) fails here it will fail in
 * production for the same reason, and no amount of site work fixes it.
 *
 *   node scripts/verify-hindi.mjs                       # default sample
 *   node scripts/verify-hindi.mjs naruto-shippuden-1x1  # specific slugs
 *   ANIMESALT_PROXY=https://… node scripts/verify-hindi.mjs
 */

import { episodeAnimeSalt, animesaltBase, animesaltProxy } from '../lib/animesalt.js';

const SAMPLES = [
  'naruto-shippuden-1x1',
  'naruto-shippuden-19x400',
  'blue-box-season-2-2x11',
];

const slugs = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const targets = slugs.length ? slugs : SAMPLES;

const ok = (value) => `\x1b[32m${value}\x1b[0m`;
const bad = (value) => `\x1b[31m${value}\x1b[0m`;
const dim = (value) => `\x1b[2m${value}\x1b[0m`;

/** HEAD the manifest: proves the signed URL is usable from this machine. */
async function headOf(url) {
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { range: 'bytes=0-511', 'user-agent': 'Mozilla/5.0 (compatible; toonsworld-verify)' },
      signal: AbortSignal.timeout(15_000),
    });
    await res.body?.cancel?.().catch(() => {});
    return { status: res.status, type: res.headers.get('content-type') || '' };
  } catch (error) {
    return { status: 0, error: error?.name || 'fetch failed' };
  }
}

console.log(`AnimeSalt base:  ${animesaltBase()}`);
console.log(`AnimeSalt proxy: ${animesaltProxy() || dim('(none — direct)')}`);
console.log('');

let failures = 0;

for (const slug of targets) {
  let result;
  try {
    result = await episodeAnimeSalt(slug, {});
  } catch (error) {
    failures++;
    console.log(`${bad('✗')} ${slug} — ${error?.message || error}`);
    if (error?.kind === 'challenge') {
      console.log(dim('    Cloudflare challenged this IP. Set ANIMESALT_PROXY to a Worker.'));
    }
    continue;
  }

  console.log(`${slug}  ${dim(`${result.embeds} CDN embed(s), ${result.tracks.length} language track(s)`)}`);
  if (!result.servers.length) {
    failures++;
    console.log(`  ${bad('✗')} no servers on the page`);
  }

  for (const server of result.servers) {
    if (server.status === 'direct') {
      const probe = await headOf(server.streamUrl);
      const reachable = probe.status >= 200 && probe.status < 400;
      if (!reachable) failures++;
      console.log(`  ${reachable ? ok('✓') : bad('✗')} ${server.name.padEnd(20)} ${server.status}`
        + `  ${dim(`HEAD ${probe.status || probe.error} ${probe.type || ''}`)}`);
    } else if (server.status === 'gated') {
      console.log(`  ${dim('•')} ${server.name.padEnd(20)} gated  ${dim(`${server.note || ''}`
        + (server.languages.length ? ` (${server.languages.join(', ')})` : ''))}`);
    } else {
      failures++;
      console.log(`  ${bad('✗')} ${server.name.padEnd(20)} ${server.status}  ${dim(server.note || '')}`);
    }
  }
  console.log('');
}

console.log(failures === 0
  ? ok('Every sampled episode resolved to a playable stream from this machine.')
  : bad(`${failures} problem(s). A 403/timeout on the manifest means this IP cannot use the`
    + ' signed URL — the /api/stream proxy will hit exactly that.'));
process.exit(failures ? 1 : 0);
