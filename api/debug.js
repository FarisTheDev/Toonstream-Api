// api/debug.js — TEMPORARY diagnostic endpoint (to be removed after fix)
// Returns raw HTML + structural summary of a target page for regex debugging.
export const config = { runtime: 'edge' };

import { fetchPage } from '../lib/scrape.js';
import { json, guardMethod } from '../lib/helper.js';

function structureSummary(html) {
  const ids = new Set();
  for (const m of html.matchAll(/\sid="([^"]+)"/g)) ids.add(m[1]);
  const classes = new Set();
  for (const m of html.matchAll(/\sclass="([^"]+)"/g)) {
    for (const c of m[1].split(/\s+/)) if (c) classes.add(c);
  }
  const tags = {};
  for (const m of html.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)\b/g)) {
    tags[m[1].toLowerCase()] = (tags[m[1].toLowerCase()] || 0) + 1;
  }
  return { ids: [...ids].sort(), classes: [...classes].sort(), tags };
}

export default async function handler(req) {
  const guard = guardMethod(req);
  if (guard) return guard;

  const { searchParams } = new URL(req.url);
  const path = searchParams.get('path') || '/';

  try {
    const { html, baseUrl } = await fetchPage(path);
    return json({
      success: true,
      path,
      baseUrl,
      length: html.length,
      structure: structureSummary(html),
      html,
    });
  } catch (err) {
    return json({ success: false, error: err.message }, 500);
  }
}
