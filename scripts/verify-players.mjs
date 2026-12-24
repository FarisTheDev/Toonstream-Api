#!/usr/bin/env node
/**
 * scripts/verify-players.mjs — prove, per server, whether an episode actually
 * plays — then write the list of hosts that do not.
 *
 * The API tells you what it *resolved*; only a browser can tell you what a
 * person sees. This walks every server of every sampled episode and answers one
 * question per row: did media actually start?
 *
 *   node scripts/verify-players.mjs                       # 6 latest episodes
 *   node scripts/verify-players.mjs --limit 20 --write-dead
 *   node scripts/verify-players.mjs --slug one-piece-1x1 --slug naruto-1x1
 *   npm run verify:players -- --api https://toonstreamapi-six.vercel.app
 *
 * Two backends:
 *   puppeteer  real headless Chrome. Watches network requests from *every*
 *              frame, so a cross-origin embed counts as playing only when it
 *              fetches an HLS playlist / segment / media file. This is the
 *              honest answer; it needs `npm i -D puppeteer` (or a local Chrome
 *              via CHROME_PATH + puppeteer-core).
 *   node       no browser: follows the redirect chain and reads the embed HTML.
 *              Strong verdicts for a host that answers 500 or an empty page;
 *              a host whose player builds its source in JavaScript will look
 *              like `html-no-media`, which is a hint, not proof.
 *
 * `--write-dead` rewrites site/dead-hosts.json. Only evidence a host itself
 * produced (HTTP error, empty page, or a browser that never fetched media) is
 * written — connection failures are recorded as `network` and left out, because
 * those describe your ISP, not the host, and the site ignores them.
 *
 * Exit code: 0 = every sampled episode has at least one working server,
 * 1 = at least one episode has none, 2 = the run could not start.
 */

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* -------------------------------- options -------------------------------- */

const argv = process.argv.slice(2);
const flag = (name, fallback = undefined) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : fallback;
};
const many = (name) => argv.reduce((acc, arg, i) => (arg === `--${name}` && argv[i + 1] ? [...acc, argv[i + 1]] : acc), []);
const num = (name, fallback) => {
  const raw = flag(name);
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const api = String(flag('api', process.env.TW_API || 'https://toonstreamapi-six.vercel.app')).replace(/\/+$/, '');
const limit = num('limit', 6);
const fromHome = num('from-home', 0);
const timeout = num('timeout', 20_000);
const playWindow = num('play-window', 12_000);
const concurrency = num('concurrency', 3);
const backendRequested = String(flag('backend', 'auto'));
const outDir = String(flag('out', 'verify-out'));
const writeDead = Boolean(flag('write-dead', false));
const wantJson = Boolean(flag('json', false));
const slugs = many('slug');

if (!/^https?:\/\//i.test(api)) {
  console.error(`Not an http(s) API base: ${api}`);
  process.exit(2);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const deadFile = join(root, 'site', 'dead-hosts.json');

/* --------------------------------- helpers -------------------------------- */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(path, ms = 60_000) {
  const res = await fetch(api + path, {
    signal: AbortSignal.timeout(ms),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`GET ${path} → HTTP ${res.status}`);
  const body = await res.json();
  if (body?.success === false) throw new Error(`GET ${path} → API error: ${body?.message || body?.error || 'unknown'}`);
  return body;
}

const hostOf = (value) => {
  try { return new URL(value).hostname.toLowerCase(); } catch { return ''; }
};

const slugOf = (value) => String(value ?? '').trim().replace(/\/+$/, '').split('/').pop() || '';

const pad = (text, width) => {
  const value = String(text ?? '');
  return value.length >= width ? `${value.slice(0, Math.max(0, width - 1))}…` : value.padEnd(width);
};

const colour = process.stdout.isTTY
  ? (code) => (text) => `\u001b[${code}m${text}\u001b[0m`
  : () => (text) => String(text);
const green = colour(32);
const red = colour(31);
const dim = colour(2);
const yellow = colour(33);

/* -------------------------- what counts as playing ------------------------ */

/** Requests a player makes only once it is genuinely starting playback.
 *  Segments are matched through their directory (`/hls/seg-1.ts`) so an app
 *  bundle called `main.ts` is never mistaken for video. */
const MEDIA_RE = /\.(?:m3u8|mp4|m4s|webm|mkv|mpd)(?:$|[?#])|\/(?:hls|hls2|stream|seg|segment|video|media)\/[^?#]*\.(?:ts|aac)(?:$|[?#])|\/manifest|\bmimeType=video|application\/vnd\.apple\.mpegurl/i;
/** Markup hints that a page knows where its media is (proof-light). */
const HINT_RE = /\.m3u8|\.mp4|\.webm|jwplayer|videojs|hls\.js|dash\.js|sources\s*:|file\s*:\s*["']/i;

const VERDICTS = {
  playing: { ok: true, proof: true, label: 'playing' },
  'direct-media': { ok: true, proof: true, label: 'direct media' },
  'html-media': { ok: true, proof: false, label: 'media in page' },
  'no-media': { ok: false, proof: false, label: 'loaded, no media' },
  'html-no-media': { ok: false, proof: false, label: 'page, no media' },
  'empty-page': { ok: false, proof: false, label: 'empty page' },
  'net-error': { ok: false, proof: false, label: 'unreachable' },
};

const isHttpFailure = (verdict) => /^http-\d+$/.test(verdict);

/* A 404/410 or a 5xx is the host's own answer. A 401/403/429/451/503 is a wall
 * or a bad minute — often aimed at *this* datacenter IP — so it is never
 * written as "dead". */
function classifyHttp(status) {
  if (status === 404 || status === 410) return 'gone';
  if (status === 401 || status === 403 || status === 429 || status === 451 || status === 503) return 'blocked';
  if (status >= 500) return 'error';
  return 'blocked';
}

/* ------------------------------- the API side ----------------------------- */

async function discoverSlugs() {
  if (slugs.length) return slugs.slice(0, limit);
  console.log(dim(`Sampling the ${limit} most recent episodes from ${api}/home`));
  const home = await getJson('/home');
  const data = home?.data || home;
  const rows = [
    ...(data?.latestEpisodes || []),
    ...(data?.latestSeries || []),
    ...(data?.featured || []),
  ];
  const found = [];
  for (const row of rows) {
    const url = row?.url || row?.href || '';
    if (/\/episode\//i.test(url)) found.push(slugOf(url));
    if (found.length >= (fromHome || limit)) break;
  }
  if (!found.length) {
    throw new Error('No episode slugs in /home. Pass --slug <episode-slug> (e.g. --slug one-piece-1x1).');
  }
  return [...new Set(found)].slice(0, limit);
}

async function serversFor(slug) {
  const body = await getJson(`/api/episode?slug=${encodeURIComponent(slug)}`);
  const data = body?.data || body;
  return (data?.servers || []).map((server, index) => ({
    slug,
    index,
    name: server.name || server.serverName || `Server ${index + 1}`,
    src: server.src || server.originalSrc || '',
    streamUrl: server.streamUrl || '',
    status: server.status || '',
    playback: server.playback || '',
    host: hostOf(server.originalSrc || server.src || ''),
  }));
}

/* ---------------------------- backend: puppeteer -------------------------- */

async function launchPuppeteer() {
  let puppeteer;
  let executablePath;
  try {
    puppeteer = (await import('puppeteer')).default;
  } catch {
    try {
      puppeteer = (await import('puppeteer-core')).default;
      executablePath = process.env.CHROME_PATH;
      if (!executablePath) {
        throw new Error('puppeteer-core needs CHROME_PATH=/path/to/chrome (or install the full `puppeteer` package)');
      }
    } catch (err) {
      throw new Error(`No browser backend available: ${err.message}`);
    }
  }
  return puppeteer.launch({
    headless: true,
    executablePath,
    args: ['--autoplay-policy=no-user-gesture-required', '--no-sandbox', '--disable-dev-shm-usage', '--mute-audio'],
  });
}

async function playWithPuppeteer(browser, server, shotPath, windowMs = playWindow) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const media = [];
  const failures = [];
  page.on('request', (req) => {
    const url = req.url();
    if (req.resourceType() === 'media' || MEDIA_RE.test(url)) media.push(url);
  });
  page.on('requestfailed', (req) => {
    if (req.isNavigationRequest()) failures.push(req.failure()?.errorText || 'failed');
  });

  const target = server.playback === 'stream' && server.streamUrl ? server.streamUrl : server.src;
  let status = null;
  let navError = null;
  try {
    const response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout });
    status = response?.status() ?? null;
  } catch (err) {
    navError = err.message;
  }

  // Give a JS player a real chance to build its source and ask for media.
  const deadline = Date.now() + windowMs;
  while (!media.length && !navError && Date.now() < deadline) {
    await sleep(250);
    if (await page.isClosed().catch(() => true)) break;
  }

  // Same-origin <video> (our own /api/stream pages) can report readyState.
  let ready = 0;
  try {
    ready = await page.evaluate(() => {
      const videos = [...document.querySelectorAll('video')];
      return videos.reduce((best, v) => Math.max(best, v.readyState || 0), 0);
    });
  } catch { /* page went away */ }

  try {
    await mkdir(outDir, { recursive: true });
    await page.screenshot({ path: shotPath });
  } catch { /* screenshots are a convenience */ }

  await page.close().catch(() => {});

  let verdict;
  if (media.length || ready >= 2) verdict = 'playing';
  else if (navError && /ERR_(CONNECTION|NAME|TIMED_OUT|RESET|BLOCKED|TUNNEL|SSL|CERT)/i.test(navError)) verdict = 'net-error';
  else if (status && status >= 400) verdict = `http-${status}`;
  else if (navError) verdict = 'net-error';
  else verdict = 'no-media';

  return {
    verdict,
    proof: media.length > 0,
    detail: media[0] || navError || (status ? `HTTP ${status}` : (failures[0] || '')),
  };
}

/* ------------------------------ backend: node ----------------------------- */

async function playWithNode(server) {
  const target = server.playback === 'stream' && server.streamUrl ? server.streamUrl : server.src;
  if (!target) return { verdict: 'empty-page', proof: false, detail: 'no URL' };

  const hops = [];
  let url = target;
  let res;
  for (let hop = 0; hop < 6; hop++) {
    try {
      res = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout),
        headers: { accept: 'text/html,application/xhtml+xml,video/*,*/*;q=0.8' },
      });
    } catch (err) {
      return { verdict: 'net-error', proof: false, detail: `${err.name}: ${err.message}` };
    }
    hops.push(`${res.status} ${hostOf(url)}`);
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) break;
      url = new URL(next, url).href;
      continue;
    }
    break;
  }

  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (res.status >= 400) {
    return { verdict: `http-${res.status}`, proof: false, detail: hops.join(' → ') };
  }
  if (/^video\/|mpegurl|dash\+xml/.test(type)) {
    return { verdict: 'direct-media', proof: true, detail: `${type} · ${hops.slice(-1)[0]}` };
  }

  let body = '';
  try {
    body = (await res.text()).slice(0, 400_000);
  } catch { /* truncated bodies are fine */ }

  if (body.trim().length < 120) {
    return { verdict: 'empty-page', proof: false, detail: `${hops.join(' → ')} · ${body.trim().length} bytes` };
  }
  if (HINT_RE.test(body)) {
    return { verdict: 'html-media', proof: false, detail: hops.join(' → ') };
  }
  return { verdict: 'html-no-media', proof: false, detail: hops.join(' → ') };
}

/* --------------------------------- running -------------------------------- */

async function runSampled(backend) {
  const sampled = await discoverSlugs();
  const rows = [];
  let browser = null;

  if (backend === 'puppeteer') {
    try {
      browser = await launchPuppeteer();
      console.log(dim(`Headless: ${await browser.version()}`));
    } catch (err) {
      if (backendRequested === 'puppeteer') throw err;
      console.log(yellow(`Puppeteer unavailable (${err.message}).`));
      console.log(yellow('Falling back to --backend node: no browser, weaker verdicts.'));
      backend = 'node';
    }
  }
  console.log(dim(`Backend: ${backend} · ${sampled.length} episode(s) · ${concurrency} at a time\n`));

  try {
    for (const slug of sampled) {
      let servers = [];
      try {
        servers = await serversFor(slug);
      } catch (err) {
        console.log(`${red('✗')} ${slug} — ${err.message}`);
        rows.push({ slug, server: '(none)', host: '', verdict: 'api-error', detail: err.message });
        continue;
      }
      if (!servers.length) {
        console.log(`${red('✗')} ${slug} — the API returns no servers at all`);
        continue;
      }

      for (let start = 0; start < servers.length; start += concurrency) {
        const batch = servers.slice(start, start + concurrency);
        const results = await Promise.all(batch.map(async (server) => {
          const shot = join(outDir, `${slug}--${server.index + 1}.png`);
          const outcome = backend === 'puppeteer'
            ? await playWithPuppeteer(browser, server, shot).catch((err) => ({ verdict: 'net-error', proof: false, detail: err.message }))
            : await playWithNode(server);
          const meta = VERDICTS[outcome.verdict] || { ok: false, proof: false, label: outcome.verdict };
          return { ...server, ...outcome, ok: isHttpFailure(outcome.verdict) ? false : meta.ok, label: meta.label };
        }));

        for (const row of results) {
          const mark = row.ok ? green('✓') : red('✗');
          console.log(`${mark} ${pad(row.slug, 30)} ${pad(row.name, 16)} ${pad(row.host, 26)} ${pad(row.label, 18)} ${dim(row.detail || '')}`);
          rows.push({
            slug: row.slug,
            server: row.name,
            host: row.host,
            apiStatus: row.status,
            verdict: row.verdict,
            ok: row.ok,
            proof: Boolean(row.proof),
            detail: row.detail || '',
          });
        }
      }

      const played = rows.filter((row) => row.slug === slug && row.ok).length;
      if (!played) console.log(yellow(`  ↳ ${slug}: no server played.`));
    }
  } finally {
    await browser?.close().catch(() => {});
  }

  return rows;
}

function summarise(rows) {
  const byHost = new Map();
  for (const row of rows) {
    if (!row.host) continue;
    const entry = byHost.get(row.host) || { host: row.host, ok: 0, proof: 0, failures: [] };
    if (row.ok) entry.ok += 1;
    if (row.proof) entry.proof += 1;
    if (!row.ok) entry.failures.push(row.verdict);
    byHost.set(row.host, entry);
  }

  console.log(`\n${pad('HOST', 30)}${pad('PLAYS', 8)}${pad('FAILS', 8)}VERDICT`);
  for (const entry of [...byHost.values()].sort((a, b) => b.ok - a.ok)) {
    const codes = entry.failures.filter(isHttpFailure).map((v) => Number(v.split('-')[1]));
    const dead = codes.some((code) => classifyHttp(code) !== 'blocked') || entry.failures.includes('empty-page');
    const blocked = !dead && codes.length > 0;
    const unreachable = !entry.ok && entry.failures.every((v) => v === 'net-error');
    const label = entry.ok ? 'works' : dead ? 'dead' : unreachable ? 'unreachable here'
      : blocked ? 'wall (not proof)' : 'suspect';
    const tint = entry.ok ? green : dead ? red : yellow;
    console.log(`${pad(entry.host, 30)}${pad(entry.ok, 8)}${pad(entry.failures.length, 8)}${tint(label)}`);
  }

  const series = new Set(rows.map((row) => row.slug));
  const brokenSeries = [...series].filter((slug) => !rows.some((row) => row.slug === slug && row.ok));
  return { byHost, series: [...series], brokenSeries };
}

/** Only what the host itself produced: a 5xx and an empty page are the host's
 *  fault forever; no media in a headless browser is strong enough to demote. */
function deadList(rows) {
  const hosts = {};
  const grouped = new Map();
  for (const row of rows) {
    if (!row.host) continue;
    const list = grouped.get(row.host) || [];
    list.push(row);
    grouped.set(row.host, list);
  }
  for (const [host, list] of grouped) {
    if (list.some((row) => row.ok)) continue;

    const codes = list.filter((row) => isHttpFailure(row.verdict)).map((row) => Number(row.verdict.split('-')[1]));
    const gone = codes.filter((code) => classifyHttp(code) !== 'blocked');
    const blocked = codes.filter((code) => classifyHttp(code) === 'blocked');
    const empty = list.filter((row) => row.verdict === 'empty-page').length;
    const noMedia = list.filter((row) => row.verdict === 'no-media').length;

    // "Connection refused/timeout" describes the runner's ISP, and an anti-bot
    // wall describes the runner's IP. Neither is evidence about the host, so
    // neither is shipped to every visitor.
    if (!gone.length && !empty && !noMedia) continue;

    const detail = gone.length
      ? { verdict: 'dead', reason: `HTTP ${[...new Set(gone)].join('/')}` }
      : empty
        ? { verdict: 'dead', reason: `${empty} empty page(s) — the host answers with nothing` }
        : { verdict: 'suspect', reason: `${noMedia} browser load(s) fetched no media` };
    hosts[host] = {
      ...detail,
      checks: list.length,
      ...(blocked.length ? { alsoBlocked: blocked.length } : {}),
      lastSeen: new Date().toISOString().slice(0, 10),
    };
  }
  return hosts;
}

async function writeDeadHosts(rows) {
  const hosts = deadList(rows);
  let previous = { hosts: {} };
  try { previous = JSON.parse(await readFile(deadFile, 'utf8')); } catch { /* first run */ }
  const merged = { ...(previous.hosts || {}), ...hosts };

  const payload = {
    generatedAt: new Date().toISOString(),
    generator: 'scripts/verify-players.mjs',
    note: 'Hosts a real browser could not get to play. They stay selectable but start behind every host known to work, and automatic failover walks past them.',
    hosts: merged,
  };
  await writeFile(deadFile, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`\n${green('✓')} wrote ${Object.keys(hosts).length} host(s) to site/dead-hosts.json (${Object.keys(merged).length} total)`);
  for (const [host, info] of Object.entries(hosts)) console.log(`  ${host} — ${info.verdict}: ${info.reason}`);
  if (!Object.keys(hosts).length) console.log(dim('  Nothing new to record: every failing host looked like a local network problem.'));
}

/* ---------------------------------- main ---------------------------------- */

async function main() {
  const rows = await runSampled(backendRequested === 'auto' ? 'puppeteer' : backendRequested);
  if (!rows.length) {
    console.error('Nothing was checked.');
    process.exit(2);
  }

  const { series, brokenSeries } = summarise(rows);

  await mkdir(outDir, { recursive: true });
  const report = {
    generatedAt: new Date().toISOString(),
    api,
    backend: backendRequested,
    episodes: series.length,
    servers: rows.length,
    playing: rows.filter((row) => row.ok).length,
    brokenSeries,
    rows,
  };
  await writeFile(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

  if (writeDead) await writeDeadHosts(rows);

  console.log(`\n${rows.filter((row) => row.ok).length}/${rows.length} servers play · ${series.length - brokenSeries.length}/${series.length} episodes have at least one working server`);
  console.log(dim(`report + screenshots: ${outDir}/`));
  if (wantJson) console.log(JSON.stringify(report, null, 2));

  if (brokenSeries.length) {
    console.log(red(`\nNo working server: ${brokenSeries.join(', ')}`));
    process.exit(1);
  }
  process.exit(0);
}

export { MEDIA_RE, HINT_RE, classifyHttp, deadList, isHttpFailure, playWithPuppeteer, playWithNode };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(red(`verify-players: ${err.message}`));
    process.exit(2);
  });
}
