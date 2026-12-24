# toon_stream_api — API Reference

A JSON scraping/metadata API for the cartoon & anime site **tooniboy.xyz**.
Every endpoint is a Vercel **Edge Function** under [`api/`](api/): it fetches an
upstream page with browser-like headers, parses the HTML, and returns JSON.

| | |
|---|---|
| **Production host** | `https://toon-stream-api.vercel.app` (examples below use `https://<your-host>`) |
| **Upstream target** | `BASE_URL` in [`src/config.js`](src/config.js) — currently `https://tooniboy.xyz` |
| **Runtime** | Vercel Edge (`export const config = { runtime: 'edge' }` in every handler) |
| **Methods** | `GET` / `HEAD` — `OPTIONS` answers CORS preflight, anything else → `405` |
| **CORS** | every response carries `Access-Control-Allow-Origin: *` |
| **Caching** | `200` → `Cache-Control: public, s-maxage=300, stale-while-revalidate=600`; errors → `no-store` |
| **Limits** | 1024 MB / 60 s per function (`vercel.json`); page fetches time out after 30 s (10 s per embed hop, 25 s for the stream proxy) |
| **Anti-bot** | browser-faithful headers, `Referer`/`Origin` chains across embed hops, per-host cookie persistence, Cloudflare/challenge classification, packed-script (`eval(function(p,a,c,k,e,d)…)`) unpacking for JW Player-style pages, and one automatic bypass retry in `/api/stream` |
| **Auth** | none — the API is open |

---

## Contents

- [Quick start](#quick-start)
- [Routing](#routing)
- [Response conventions](#response-conventions)
- [Shared object shapes](#shared-object-shapes)
- [Endpoint reference](#endpoint-reference)
  - [Content & discovery](#content--discovery)
    - [`GET /`](#get--) — site meta
    - [`GET /home`](#get--home) — homepage bundle
    - [`GET /search/:query`](#get--searchquery) — search
    - [`GET /series`](#get--series) — series listing
    - [`GET /series/:slug`](#get--seriesslug) — series detail + episodes
    - [`GET /episode/:slug`](#get--episodeslug) — episode detail + servers
    - [`GET /movies`](#get--movies) — movies listing
    - [`GET /movies/:path`](#get--moviespath) — movie detail + players
    - [`GET /letter/:letter`](#get--letterletter) — browse A–Z
    - [`GET /cast/:cast`](#get--castcast) — browse by cast member
    - [`GET /category/:path*`](#get--categorypath) — category listing
    - [`GET /api/catalog`](#get--apicatalog) — series/movies catalog
  - [Playback](#playback)
    - [`GET /api/embed`](#get--apiembed) — embed → playable URL resolver
    - [`GET /api/stream`](#get--apistream) — CORS media/HLS proxy
    - [Browser playback quickstart](#browser-playback-quickstart)
  - [Anime (AniList + AIOStreams)](#anime-anilist--aiostreams)
    - [`GET /api/anime`](#get--apianime) — TMDB-shaped seasons from AniList
    - [`GET /api/anime?anilist=&episode=`](#get--apianime-streams) — playable servers
  - [Hindi dubs (AnimeSalt)](#hindi-dubs-animesalt)
    - [`GET /api/hindi?search=` / `?popular=1`](#get--apihindi-grid) — the dub catalogue
    - [`GET /api/hindi?slug=&season=`](#get--apihindi-series) — seasons + episodes
    - [`GET /api/hindi?title=&season=&episode=`](#get--apihindi-other) — another catalogue's episode → this one
    - [`GET /api/hindi?episode=`](#get--apihindi-episode) — resolved playback
  - [Page chrome & utilities](#page-chrome--utilities)
    - [`GET /api/scrape`](#get--apiscrape) — menu/footer/schedule…
    - [`GET /api/extra`](#get--apiextra) — extended chrome (logo/copyright…)
    - [`GET /api/s_movies`](#get--apis_movies) — scrape any listing URL
    - [`GET /api/proxy`](#get--apiproxy) — raw HTML proxy (catch-all)
- [Errors](#errors)
- [Development](#development)

---

## Quick start

```bash
# Homepage: featured shows, latest rows, weekly schedule, A–Z nav
curl https://<your-host>/home

# Series with every season/episode
curl https://<your-host>/series/one-piece

# Episode with playable servers (src + CORS-safe streamUrl per server)
curl https://<your-host>/episode/one-piece-1x1

# Resolve a raw embed page to something a <video>/hls.js can play
curl "https://<your-host>/api/embed?url=https%3A%2F%2Fembed.example%2Fx%3Fid%3D1&json=1"
```

Typical player wiring: take `data.servers[].streamUrl` from `/episode/:slug`
(it is already a `/api/stream?url=…` proxy URL) and hand it to your player —
see [Browser playback quickstart](#browser-playback-quickstart).

---

## Routing

Each handler lives at `GET /api/<name>` and can be called directly with query
parameters. The pretty paths below are rewrites defined in
[`vercel.json`](vercel.json) (path segments → query params), so both forms work
and are equivalent:

```bash
curl https://<your-host>/search/naruto              # pretty
curl "https://<your-host>/api/search?q=naruto"      # explicit (add &page=2 here)
```

| Pretty route | Handler | Parameters |
|---|---|---|
| `GET /` | [`api/index.js`](api/index.js) | — |
| `GET /home` | [`api/home.js`](api/home.js) | — |
| `GET /search/:query` | [`api/search.js`](api/search.js) | `q`, `page` |
| `GET /series` · `/series/page/:page` | [`api/series_page.js`](api/series_page.js) | `page` |
| `GET /series/:slug` | [`api/series.js`](api/series.js) | `slug` |
| `GET /episode/:slug` | [`api/episode.js`](api/episode.js) | `slug` |
| `GET /movies` · `/movies/page/:page` | [`api/movies_page.js`](api/movies_page.js) | `page` |
| `GET /movies/:path` | [`api/movies.js`](api/movies.js) | `path` |
| `GET /letter/:letter` · `/letter/:letter/page/:page` | [`api/letter.js`](api/letter.js) | `letter`, `page` |
| `GET /cast/:cast` · `/cast_tv/:cast` (+ `/page/:page`) | [`api/cast.js`](api/cast.js) | `cast`, `page` |
| `GET /category/:path*` (+ `/page/:page`) | [`api/category.js`](api/category.js) | `path`, `page` |
| `GET /api/catalog` | [`api/catalog.js`](api/catalog.js) | `type`, `page` |
| `GET /api/embed` | [`api/embed.js`](api/embed.js) | `url`, `json`, `trid`, `trtype` |
| `GET /api/stream` | [`api/stream.js`](api/stream.js) | `url` |
| `GET /api/scrape` | [`api/scrape.js`](api/scrape.js) | `section`, `s` |
| `GET /api/extra` | [`api/extra.js`](api/extra.js) | `section`, `s` |
| `GET /api/s_movies` | [`api/s_movies.js`](api/s_movies.js) | `url` |
| `GET /api/proxy` | [`api/proxy.js`](api/proxy.js) | `path` |
| *any unmatched path* | [`api/proxy.js`](api/proxy.js) (catch-all) | `path` |

> Pagination is only exposed as a query parameter — call the `/api/...` form
> with `&page=N` for pages beyond the first (the pretty `/search/:query` route
> maps only the query).

---

## Response conventions

Most endpoints use this envelope:

```jsonc
{
  "success": true,
  "data":  { /* endpoint-specific payload */ },
  "stats": { /* counters, handy for UI badges */ }
}
```

A few endpoints are flatter or use a different top level — noted per endpoint
(`GET /`, `GET /category/:path*`, `GET /api/s_movies`, `GET /api/embed`).
Errors are always:

```jsonc
{ "success": false, "error": "Human-readable message" }
```

**CORS & methods:** every response includes `Access-Control-Allow-Origin: *`.
`GET` and `HEAD` are served; `OPTIONS` is answered directly (preflight echoes
the requested request headers, `Access-Control-Max-Age: 86400`), so browser apps
can call the API cross-origin without their own proxy.

**Caching:** successful JSON responses are shared-cacheable for 5 minutes
(`s-maxage=300, stale-while-revalidate=600`); error responses are `no-store`.
`/api/extra` sets `max-age=300`, `/api/stream` sets `max-age=60` for manifests
and `max-age=3600` for binary media.

---

## Shared object shapes

### Media item

Returned by search, listings, category/letter/cast pages and the "latest"/random
rows. Built by `parseMediaItem()` in [`lib/helper.js`](lib/helper.js):

```jsonc
{
  "id": "post-123",              // "post-<n>", or a slug fallback
  "title": "One Piece",
  "image": "https://…/poster.jpg",
  "imageAlt": "One Piece",
  "rating": "8.7",               // TMDB/IMDb string, or null
  "url": "/series/one-piece",    // upstream path (/series/…, /movies/…, /episode/…)
  "categories": ["action", "adventure"],
  "tags": ["shounen"],
  "cast": ["mayumi-tanaka"],     // up to 10 slugs
  "directors": [],
  "countries": [],
  "year": "1999",                // or null
  "contentType": "series"        // "series" | "movie" | "post" | null
}
```

### Pagination

From `scrapePagination()` — present on every paginated endpoint:

```jsonc
{
  "currentPage": 2,
  "totalPages": 12,
  "hasNextPage": true,
  "hasPrevPage": true,
  "nextPageUrl": "https://…/page/3/",
  "prevPageUrl": "https://…/page/1/",
  "pages": [ { "page": 1, "url": "…", "current": false }, … ]
}
```

### Term link

Categories/tags/cast/directors as `{ name, url }`:

```jsonc
{ "name": "Action", "url": "/category/action/" }
```

### Schedule entry

One weekday row of the weekly schedule (`show` on `/home` & `/api/scrape`,
`description` on `/api/extra`; `note` is the widget badge, usually
`"NEW EPISODE"`):

```jsonc
{ "time": "9:30 pm", "show": "Overgeared", "note": "NEW EPISODE" }
```

---

## Endpoint reference

### Content & discovery

---

### `GET /`

Site metadata plus the homepage article text. Handler: [`api/index.js`](api/index.js).

```bash
curl https://<your-host>/
```

```jsonc
{
  "success": true,
  "site": { "title": "Tooniboy …", "description": "…" },
  "homepage": {
    "intro": ["First paragraph", "…"],
    "sections": [ { "heading": "…", "content": "…" } ]
  },
  "suggestions": [ { "title": "…", "url": "…" } ]
}
```

`homepage` is `null` when no article structure is found.

---

### `GET /home`

Homepage bundle: logo strip, latest rows, weekly schedule and A–Z navigation.
Handler: [`api/home.js`](api/home.js).

```bash
curl https://<your-host>/home
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "https://tooniboy.xyz",
    "scrapedAt": "2026-12-20T…Z",
    "featured":       [ { "title": "…", "image": "https://…", "searchUrl": "https://…/s?q=…", "srcset": null } ],
    "latestEpisodes": [ {
      "title": "…",
      "episodeNumber": { "season": 2, "episode": 5, "full": "2x5" },
      "image": "…", "imageAlt": "…", "url": "/episode/…", "timeAgo": ""
    } ],
    "latestSeries":   [ /* Media item */ ],
    "latestMovies":   [ /* Media item */ ],
    "schedule": {
      "monday":    [ { "time": "7:30 pm", "show": "PSYREN", "note": "NEW EPISODE" } ],
      "tuesday":   [ { "time": "9:30 pm", "show": "…", "note": "NEW EPISODE" } ],
      "wednesday": [], "thursday": [], "friday": [], "saturday": [],
      "sunday":    [ { "time": "3:00 pm", "show": "Blue Box", "note": "NEW EPISODE" } ]
    },
    "alphabetNav": [ { "letter": "A", "url": "…", "active": false } ]
  },
  "stats": {
    "featuredCount": 0, "latestEpisodesCount": 0, "latestSeriesCount": 0,
    "latestMoviesCount": 0, "scheduleCount": 7, "scheduleItemsCount": 8,
    "alphabetNavCount": 0
  }
}
```

**Schedule notes**

- All seven weekday keys are always present; days the upstream publishes are
  empty arrays.
- `scheduleCount` counts **non-empty day keys**, `scheduleItemsCount` counts
  individual entries.
- On the current theme the entries are not in the HTML DOM at all — the
  `SCHEDULE / TIMING` widget hydrates client-side from an inline
  `const scheduleObj = {…}` script tag, which the parser reads directly
  (`extractScheduleObj` in [`lib/helper.js`](lib/helper.js)). The legacy
  tab-pane markup remains supported as a fallback.

---

### `GET /search/:query`

Full-text search against the upstream `/s?q=…` route. Handler:
[`api/search.js`](api/search.js) (`?q=` & `?page=`).

| Param | Where | Notes |
|---|---|---|
| `q` / `:query` | path or query | **required** — search terms |
| `page` | query | integer ≥ 1, default `1` |

Missing `q` → `400`; invalid `page` → `400`.

```bash
curl https://<your-host>/search/naruto
curl "https://<your-host>/api/search?q=naruto&page=2"
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "…",
    "searchQuery": "naruto",
    "currentPage": 1, "totalPages": 3,
    "hasResults": true,
    "results": [ /* Media item */ ],
    "pagination": {
      "hasNextPage": true, "hasPrevPage": false,
      "nextPageUrl": "…", "currentPage": 1, "totalPages": 3
    }
  },
  "stats": { "resultsCount": 24, "seriesCount": 20, "moviesCount": 4 }
}
```

---

### `GET /series`

Paginated series listing. Handler: [`api/series_page.js`](api/series_page.js).

| Param | Notes |
|---|---|
| `page` | integer ≥ 1, default `1` |

```bash
curl https://<your-host>/series
curl "https://<your-host>/api/series_page?page=2"
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "…",
    "pageUrl": "https://tooniboy.xyz/series/page/2/",
    "pageType": "series",
    "pageNumber": 2,
    "pageTitle": "Series",
    "scrapedAt": "…",
    "series":       [ /* Media item */ ],
    "pagination":   { /* Pagination */ },
    "randomSeries": [ /* Media item */ ]
  },
  "stats": { "seriesCount": 20, "randomSeriesCount": 10, "currentPage": 2, "totalPages": 57 }
}
```

---

### `GET /series/:slug`

Series detail with seasons and episode lists. Handler: [`api/series.js`](api/series.js) (`?slug=`).

Missing `slug` → `400`.

Episode rows are matched tolerantly (any class order, `AxB` / `SxE` /
"Episode N" labels, season/episode numbers in the URL, per-season containers).
Every advertised season appears in `seasons` — with an empty `episodes` array
if its episodes are not on the page — and seasons that lazy-load from their own
page (linked from the season tabs) are fetched and merged automatically
(up to 8 extra page fetches).

```bash
curl https://<your-host>/series/one-piece
```

```jsonc
{
  "success": true,
  "data": {
    "seriesSlug": "one-piece",
    "title": "One Piece",
    "image": "https://…/cover.jpg",
    "rating": "8.7",              // TMDB
    "year": "1999",
    "totalSeasons": 20,
    "totalEpisodes": 1100,
    "categories": ["Action", "Adventure"],
    "tags": ["shounen"],
    "cast": ["Mayumi Tanaka", "…"],
    "availableSeasons": [ { "seasonNumber": 1, "name": "Season 1" }, … ],
    "requestedSeasons": [1, 2, …],   // seasons present in `seasons`
    "seasons": [
      {
        "seasonNumber": 1,
        "year": "1999",
        "rating": "8.7",
        "episodes": [
          {
            "seasonNumber": 1,
            "episodeNumber": "1x1",
            "title": "I'm Luffy! …",
            "image": "https://…/ep.jpg",
            "time": "24 min",
            "url": "…/episode/one-piece-1x1/",
            "servers": [ { "serverNumber": 0, "displayNumber": 1, "name": "X", "src": null } ]
          }
        ]
      }
    ]
  },
  "stats": {
    "totalSeasons": 20, "requestedSeasons": 10,
    "fetchedEpisodes": 250, "includesServerSources": true
  }
}
```

---

### `GET /episode/:slug`

Episode detail with playable servers, sibling episodes and navigation.
Handler: [`api/episode.js`](api/episode.js) (`?slug=`). Missing `slug` → `400`.

> This is the heaviest endpoint: it resolves each server's iframe in-process
> through [`lib/embed.js`](lib/embed.js) (12 s per-server deadline, 8–10 s per
> hop) and may fetch/search the parent series page to backfill
> categories/cast/seasons when the episode page lacks them.

```bash
curl https://<your-host>/episode/one-piece-1x1
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "…",
    "episodeUrl": "https://tooniboy.xyz/episode/one-piece-1x1/",
    "episodeSlug": "one-piece-1x1",
    "pageType": "episode",
    "scrapedAt": "…",
    "title": "One Piece 1x1",
    "seriesTitle": "One Piece",
    "image": "https://…/thumb.jpg",
    "imageAlt": "…",
    "description": "…",
    "duration": "24",             // minutes, string
    "year": "1999",
    "rating": "8.7",
    "categories": [ /* Term link */ ],
    "cast":       [ /* Term link */ ],
    "languages": ["English", "Hindi"],   // detected from categories & servers
    "navigation": {
      "previousEpisode": "…/episode/…/ | null",
      "nextEpisode":     "…/episode/…/ | null",
      "seriesPage":      "…/series/…/ | null"
    },
    "seasons":  [ { "name": "Season 1", "seasonNumber": 1, "dataPost": "…", "dataSeason": "1" } ],
    "episodes": [ { "seasonNumber": 1, "episodeNumber": "1x1", "title": "…", "image": "…", "time": "…", "url": "…" } ],
    "servers": [
      {
        "serverNumber": 1,
        "displayNumber": 1,
        "name": "VidPlay",
        "targetId": "options-1",
        "isActive": true,
        "originalSrc": "https://embed.example/…",
        "src": "https://…/resolved-playable-url",  // resolved (falls back to originalSrc)
        "status": "resolved",    // resolved | no-media | dead | unreachable | timeout | direct
        "streamUrl": "https://<your-host>/api/stream?url=…"  // CORS-safe proxy, or null
      }
    ],
    "seriesSlug": "one-piece"     // only when resolved from the parent series
  },
  "stats": {
    "totalServersAvailable": 2, "serversReturned": 2,
    "castCount": 5, "categoriesCount": 3, "languagesCount": 2,
    "seasonsCount": 4, "episodesCount": 24
  }
}
```

**Server `playback` field** — how to play a server, decided for you:

| `playback` | meaning | frontend action |
|---|---|---|
| `stream` | direct media was resolved | give `streamUrl` to hls.js / `<video>` |
| `iframe` | the player page builds its own source at runtime (JW Player, WebSocket/p2p players) — no static URL exists | set an `<iframe src="{src}">`; `status` warns if the API could not verify it |
| `download` | a download link, not a player | offer it as a link |
| `null` | nothing usable | skip the server |

**Server `status` values** — use them to skip unplayable servers:

| status | meaning |
|---|---|
| `resolved` | embed chain resolved to direct media (`src` is playable) |
| `blocked` | anti-bot wall (Cloudflare/captcha/bot check) refused the embed host |
| `no-media` | page loaded but exposes nothing streamable — the player builds its source at runtime over JS/WebSocket, so no URL exists to extract. `src` is still the player page: embed it in an `<iframe>` as a fallback |
| `dead` | host says the video is expired/removed, or the domain is parked |
| `unreachable` | embed host did not respond |
| `timeout` | resolution exceeded the per-server deadline |
| `direct` | download link instead of an iframe (adds `language`, `languages`, `quality`; `streamUrl` is `null`) |

**Playing servers in the browser:** when `streamUrl` is set, hand it to your
player instead of `src` — it routes through [`/api/stream`](#get--apistream) and
is the only form that works with hls.js/fetch (raw stream hosts usually send no
`Access-Control-Allow-Origin`). When `streamUrl` is `null`, `src` is either a
wrapper embed page or a plain download link: try `src` in an `<iframe>`/
`<video>`, or re-resolve it with [`/api/embed`](#get--apiembed).

---

### `GET /movies`

Paginated movies listing. Handler: [`api/movies_page.js`](api/movies_page.js).

| Param | Notes |
|---|---|
| `page` | integer ≥ 1, default `1` |

> The upstream `/movies/` listing returns HTTP 500, so this route scrapes the
> upstream `/category/movies/` catalogue instead.

```bash
curl https://<your-host>/movies
curl "https://<your-host>/api/movies_page?page=3"
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "…",
    "pageUrl": "https://tooniboy.xyz/category/movies/page/3/",
    "pageType": "movies",
    "pageNumber": 3,
    "pageTitle": "Movies",
    "scrapedAt": "…",
    "movies":       [ /* Media item */ ],
    "pagination":   { /* Pagination */ },
    "randomMovies": [ /* Media item */ ]
  },
  "stats": { "moviesCount": 20, "randomMoviesCount": 10, "currentPage": 3, "totalPages": 42 }
}
```

---

### `GET /movies/:path`

Movie detail with video options, comments and related movies. Handler:
[`api/movies.js`](api/movies.js) (`?path=` — the movie slug, i.e. the last URL
segment). Missing `path` → `400`.

```bash
curl https://<your-host>/movies/forgotten-island
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "…",
    "movieUrl": "https://tooniboy.xyz/movies/forgotten-island/",
    "moviePath": "forgotten-island",
    "postId": "1234",
    "scrapedAt": "…",
    "movieDetails": {
      "title": "Forgotten Island",
      "posterImage": "https://…/poster.jpg",
      "posterAlt": "…",
      "backdrop": { "header": "https://…", "footer": "https://…" },
      "genres": [ /* Term link */ ],
      "tags":    [ /* Term link */ ],
      "duration": "1h 30min",
      "year": "2024",
      "description": "…",
      "language": "English",
      "quality": "HD",
      "runningTime": "90 min",
      "additionalInfo": ["Language: English", "Quality: HD", "Running time: 90 min"],
      "directors": [ /* Term link */ ],
      "cast":      [ /* Term link */ ],
      "rating": "7.1",
      "ratingSource": "TMDB"
    },
    "videoOptions": {
      "languages": [ { "language": "English", "tabId": "ln1", "active": true } ],
      "servers":   [ {
        "languageId": "ln1",
        "active": true,
        "servers": [ { "serverNumber": "1", "serverName": "VidPlay", "targetId": "options-1", "active": true } ]
      } ],
      "iframes":   [ {
        "optionId": "options-1",
        "active": true,
        "originalSrc": "https://embed.example/…",
        "src": "https://<your-host>/api/embed?url=…"   // resolver URL — call with json=1
      } ]
    },
    "comments": [ {
      "id": "comment-7", "author": "…", "avatar": "https://…",
      "date": "2025-01-01T00:00:00+00:00", "dateText": "January 1, 2025",
      "content": "…", "url": "…#comment-7"
    } ],
    "relatedMovies": [ { "title": "…", "image": "…", "imageAlt": "…", "url": "…", "rating": "6.8" } ]
  },
  "stats": {
    "hasMovieDetails": true, "hasBackdrop": true,
    "videoOptionsCount": 2, "commentsCount": 4, "relatedMoviesCount": 6
  }
}
```

---

### `GET /letter/:letter`

Browse titles starting with a letter. Handler: [`api/letter.js`](api/letter.js).

| Param | Where | Notes |
|---|---|---|
| `letter` | path | `A`–`Z` or `0-9` (case-insensitive) |
| `page` | query | integer ≥ 1 — or use `/letter/:letter/page/:page` |

Invalid letter/page → `400`.

```bash
curl https://<your-host>/letter/a
curl https://<your-host>/letter/0-9/page/2
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "…",
    "letter": "A",
    "currentPage": 1, "totalPages": 3,
    "alphabetNav": [ { "letter": "A", "url": "…", "active": true } ],
    "results":    [ /* Media item */ ],
    "pagination": { /* Pagination */ }
  },
  "stats": { "resultsCount": 20, "seriesCount": 18, "moviesCount": 2, "alphabetNavCount": 27 }
}
```

---

### `GET /cast/:cast`

Titles featuring a cast member. Handler: [`api/cast.js`](api/cast.js).
Aliases: `/cast_tv/:cast` (both accept `/page/:page`); or
`/api/cast?cast=…&page=…`. Missing `cast` → `400`; unknown cast page → `404`.

The cast name is slugified (`"Mayumi Tanaka"` → `mayumi-tanaka`) and fetched
from the upstream `/cast_tv/<slug>/` pages.

```bash
curl https://<your-host>/cast/mayumi-tanaka
curl "https://<your-host>/api/cast?cast=Mayumi%20Tanaka&page=2"
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "…",
    "pageUrl": "https://tooniboy.xyz/cast_tv/mayumi-tanaka/page/2/",
    "pageType": "cast",
    "castName": "Mayumi Tanaka",
    "castSlug": "mayumi-tanaka",
    "pageNumber": 2,
    "scrapedAt": "…",
    "content":      [ /* Media item */ ],
    "pagination":   { /* Pagination */ },
    "randomSeries": [ /* Media item */ ],
    "randomMovies": [ /* Media item */ ]
  },
  "stats": {
    "contentCount": 20, "seriesCount": 18, "moviesCount": 2,
    "randomSeriesCount": 10, "randomMoviesCount": 10,
    "currentPage": 2, "totalPages": 3
  }
}
```

---

### `GET /category/:path*`

Any upstream category listing (multi-segment paths supported). Handler:
[`api/category.js`](api/category.js) (`?path=` & `?page=`).

| Param | Notes |
|---|---|
| `path` | **required** — category path (may contain `/`) |
| `page` | integer ≥ 1 |

Missing `path` → `400`; unknown category → `404` `Category not found.`

```bash
curl https://<your-host>/category/action
curl https://<your-host>/category/movies/anime/page/2
curl "https://<your-host>/api/category?path=action&page=2"
```

> This endpoint uses a flatter envelope than the others.

```jsonc
{
  "success": true,
  "category": "action",
  "page": 1,
  "baseUrl": "…",
  "total_items": 20,
  "items": [ /* Media item */ ],
  "pagination": { /* Pagination */ }
}
```

---

### `GET /api/catalog`

Series and movies catalog in one endpoint. Handler: [`api/catalog.js`](api/catalog.js).

| Param | Default | Notes |
|---|---|---|
| `type` | `series` | `series` or `movies` (anything else → `400`) |
| `page` | `1` | integer ≥ 1 |

`type=series` scrapes upstream `/series/…`, `type=movies` scrapes upstream
`/category/movies/…` (the upstream `/movies/` listing is broken).

```bash
curl "https://<your-host>/api/catalog?type=movies&page=2"
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "…",
    "catalogUrl": "https://tooniboy.xyz/category/movies/page/2/",
    "catalogType": "movies",
    "currentPage": 2,
    "totalPages": 42,
    "results":   [ /* Media item */ ],
    "pagination": { /* Pagination */ }
  },
  "stats": { "resultsCount": 20, "seriesCount": 0, "moviesCount": 20 }
}
```

---

### Playback

---

### `GET /api/embed`

Resolves an embed/hosting page to its actual playable URL. Handler:
[`api/embed.js`](api/embed.js); shared logic in [`lib/embed.js`](lib/embed.js).

| Param | Notes |
|---|---|
| `url` | **required** — the embed page URL (URL-encoded). Absolute, protocol-relative, or site-relative (resolved against `BASE_URL`). |
| `json` | `1` to get JSON instead of a `302` redirect |
| `referer` | optional — player/source page sent as `Referer` on the first hop (hotlink-protected embed hosts check it) |
| `trid`, `trtype` | optional; forwarded onto the resolved URL (also read from `url`'s own query) |

Missing `url` → `400`; unresolvable URL → `400`.

Resolution handles lazy-loaded iframes (`data-src`/`data-lazy-src`/`data-embed`),
HTML entities and JS escapes in srcs, relative/protocol-relative URLs, direct
media URLs (`.mp4`/`.m3u8` in inline `file`/`sources` entries), and **nested
embed chains** — when the first iframe is itself another wrapper page it is
followed until streamable media is found (time-boxed: 20 s total, 10 s per
fetch). All emitted URLs are absolute.

**Anti-bot behaviour:** every hop sends browser-faithful headers with a
`Referer` chain (later hops referer their parent page) and accurate
`Sec-Fetch-*` context; `Set-Cookie` values are persisted per host and replayed
on later hops. If a host answers with a Cloudflare/captcha/bot wall, the
resolution reports `status: "blocked"` (+ `blocked_by`) instead of a misleading
`unreachable`.

```bash
# machine-readable
curl "https://<your-host>/api/embed?url=https%3A%2F%2Fembed.example%2Fx%3Fid%3D1&json=1"

# browser-friendly: 302 straight to the resolved playable URL
curl -I "https://<your-host>/api/embed?url=https%3A%2F%2Fembed.example%2Fx%3Fid%3D1"
```

```jsonc
// ?json=1 — playable targets are mirrored at the top level and under `result`
{
  "parsed": {
    "original_url": "…",
    "cleaned_url":  "…",
    "trid": null,
    "trtype": null
  },
  "resolved_url": "https://embed.example/x?id=1",
  "status": "resolved",  // resolved | blocked | no-media | dead | unreachable
  "blocked_by": null,    // cloudflare | challenge | bot-wall | rate-limit | null
  "iframe_src": "https://cdn.example/player/abc",   // first player iframe, or null
  "video_url": "https://cdn.example/stream.mp4",    // best direct media, or null
  "stream_url": "https://<your-host>/api/stream?url=https%3A%2F%2F…", // CORS-safe proxy, or null
  "media_urls": ["https://cdn.example/stream.mp4"], // all media URLs found (absolute)
  "redirect_target": "https://cdn.example/stream.mp4",
  "result": { /* same six fields, kept for compatibility */ }
}
```

`status` lets consumers skip servers that cannot play: **`resolved`** (direct
media found), **`blocked`** (anti-bot wall — see `blocked_by`: `cloudflare`,
`challenge`, `bot-wall`, `rate-limit`), **`no-media`** (page loaded but nothing
streamable — typically JS-only players), **`dead`** (video expired/removed or
domain parked), **`unreachable`** (host did not respond).

Without `json=1` the response is a **302** to `redirect_target` (direct media
first — what players can actually play — else the player iframe, else the
original page). All responses carry `Access-Control-Allow-Origin: *`.

---

### `GET /api/stream`

CORS media proxy — fetches a stream server-side and re-serves it with
`Access-Control-Allow-Origin: *`, so browser players work against hosts that
send no CORS headers. Handler: [`api/stream.js`](api/stream.js).

| Param | Notes |
|---|---|
| `url` | **required** — absolute media URL (URL-encoded): `.m3u8` / `.ts` / `.mp4` / `.m4s` / `.aac` / `.mp3` / `.vtt` / `.webm` / … or an `/hls/`·`manifest`·`playlist` path |
| `referer` | optional — player/embed page sent as `Referer` (hotlink-protected hosts require it; the `streamUrl`s the API emits already carry the embed page) |
| `cookie` | optional — `Cookie` header value to forward (e.g. a `cf_clearance`/session cookie). An inbound `Cookie` request header is forwarded too. |

HLS manifests (`.m3u8`) are **rewritten**: every URI inside — segment lines,
variant playlists, and `URI="…"` attributes on `#EXT-X-KEY` / `#EXT-X-MAP` /
`#EXT-X-MEDIA` — routes back through `/api/stream`, so the whole tree (segments,
keys, subtitles) loads cross-origin once playback starts here. Binary media is
streamed through unchanged; request `Range` headers are forwarded so seeking
works. Relayed response headers: `Content-Type`, `Content-Length`,
`Content-Range`, `Accept-Ranges`, `ETag`, `Last-Modified`
(+ `Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges`).

**Anti-hotlink / anti-bot handling:** requests are sent with browser-faithful
headers (`Sec-Fetch-Dest: video`, accurate `Sec-Fetch-Site`, `Referer`,
`Origin`, `Cookie`). If the host refuses with a challenge/bot wall, the proxy
**retries once** with a same-origin `Referer` + `Origin` plus any cookies the
challenge just issued. If the retry is still refused, the response is a
structured JSON error — never challenge HTML inside a player:

```jsonc
// HTTP 403 (or the upstream 429/503)
{
  "success": false,
  "status": "blocked",
  "blockedBy": "cloudflare",        // cloudflare | challenge | bot-wall | rate-limit
  "upstreamStatus": 403,
  "error": "Upstream anti-bot check refused the request (cloudflare, HTTP 403). …"
}
```

Recovery options: pass the real player page as `referer=`, attach a clearance
cookie via `cookie=` (or a `Cookie` request header), or retry later.

```bash
# play an HLS master through the proxy (rewritten + CORS)
curl "https://<your-host>/api/stream?url=https%3A%2F%2Fcdn.example%2Fhls%2Fmaster.m3u8%3Ft%3D1"
```

```js
// hls.js — start from the proxied manifest
hls.loadSource(`${API_BASE}/api/stream?url=${encodeURIComponent(m3u8Url)}`);
hls.attachMedia(video);
// plain <video> mp4 — same proxy works
video.src = `${API_BASE}/api/stream?url=${encodeURIComponent(mp4Url)}`;
```

The `stream_url` / `streamUrl` fields on [`/api/embed`](#get--apiembed) and
episode servers are pre-built URLs of exactly this form.

**Rails** (this is not an open proxy): http(s) only, no embedded credentials,
loopback/private/link-local/metadata hosts rejected (SSRF guard), and the target
must look like a media resource — anything else returns `400`. Upstream fetch
failures return `502`. Manifest responses cache for 60 s, binary for 1 h.

---

### Browser playback quickstart

```js
const API = 'https://<your-host>';

// 1. Episode → pick a server (skip dead/blocked ones)
const episode = await (await fetch(`${API}/episode/one-piece-1x1`)).json();
const server = episode.data.servers.find(s => s.status === 'resolved')
  ?? episode.data.servers.find(s => !['dead', 'blocked'].includes(s.status))
  ?? episode.data.servers[0];

// 2a. Preferred: CORS-safe proxy URL straight into hls.js / <video>
if (server.streamUrl) {
  hls.loadSource(server.streamUrl);          // or (video.src = server.streamUrl) for mp4
  hls.attachMedia(video);
}
// 2b. Otherwise resolve a wrapper embed yourself
else if (server.status !== 'direct') {
  const r = await (await fetch(`${API}/api/embed?url=${encodeURIComponent(server.src)}&json=1`)).json();
  if (r.stream_url) { hls.loadSource(r.stream_url); hls.attachMedia(video); }
}
// 2c. Download-link servers: point an <iframe>/<video> at server.src directly
```

---

### Page chrome & utilities

---

### `GET /api/scrape`

Parses the "chrome" of a page: navigation menu, footer links, weekly schedule
and sidebar random lists. Handler: [`api/scrape.js`](api/scrape.js).

| Param | Notes |
|---|---|
| `section` | optional filter: `menu`/`1`, `footer`/`2`, `schedule`/`3`, `randomSeries`/`4`, `randomMovies`/`5` |
| `s` | optional search query — scrapes the upstream search page instead of `/home` |

```bash
curl "https://<your-host>/api/scrape"                    # everything
curl "https://<your-host>/api/scrape?section=menu"       # just the menu
curl "https://<your-host>/api/scrape?section=schedule"   # weekly schedule
curl "https://<your-host>/api/scrape?s=one+piece"        # chrome of a search page
```

```jsonc
// no section → all keys:
{
  "success": true,
  "data": {
    "menu":         [ { "id": "12", "title": "Home", "url": "/", "children": [ { "id": "13", "url": "…", "title": "…" } ] } ],
    "footer":       [ { "id": "1", "title": "Privacy", "url": "…" } ],
    "schedule":     { "monday": [ { "time": "20:00", "show": "…", "note": "NEW EPISODE" } ] },
    "randomSeries": [ /* Media item */ ],
    "randomMovies": [ /* Media item */ ]
  }
}

// with section → { "success": true, "section": "menu", "data": [ … ] }
```

Invalid `section` → `400` with an `availableSections` list. The `schedule`
section reads the same inline `scheduleObj` script as [`GET /home`](#get--home)
(legacy tab-pane markup still supported).

---

### `GET /api/extra`

Extended page-chrome parser (superset of `/api/scrape`). Handler:
[`api/extra.js`](api/extra.js).

| Param | Notes |
|---|---|
| `section` | `menu`/`1`, `footer`/`2`, `schedule`/`3`, `randomSeries`/`4`, `randomMovies`/`5`, `logo`, `copyright`, `metadata` |
| `s` | optional search query (scrapes `/?s=…` upstream) |

```bash
curl "https://<your-host>/api/extra?section=logo"
```

Full response (no `section`):

```jsonc
{
  "success": true,
  "query": null,
  "data": {
    "logo":         { "url": "…", "image": "…", "alt": "…" },
    "menu":         [ { "id": 12, "title": "…", "url": "…", "hasChildren": true, "children": [ … ] } ],
    "footer":       [ { "id": 1, "title": "…", "url": "…", "rel": null } ],
    "schedule":     { "monday": { "day": "Monday", "items": [ { "time": "20:00", "description": "…", "note": "NEW EPISODE" } ], "count": 1 } },
    "randomSeries": [ { "id": 123, "title": "…", "rating": 8.7, "image": "…", "imageAlt": "…", "url": "…", "type": "series", "categories": [], "year": 2020 } ],
    "randomMovies": [ … ],
    "copyright":    { "disclaimer": "…", "copyright": "…" },
    "metadata":     {
      "totalMenuItems": 8, "totalFooterItems": 4, "scheduleDays": 7,
      "randomSeriesCount": 10, "randomMoviesCount": 10
    }
  },
  "timestamp": "…"
}
```

With `section`, `data` holds just that section (invalid value → `400`).
This endpoint caches with `Cache-Control: public, max-age=300`.

---

### `GET /api/s_movies`

Scrapes any full listing/category URL and returns a compact result list.
Handler: [`api/s_movies.js`](api/s_movies.js).

| Param | Notes |
|---|---|
| `url` | **required** — full URL of a listing page to scrape |

Missing `url` → `400`; upstream fetch failure → status-mirrored error
(`Failed to fetch page: <status>`).

```bash
curl "https://<your-host>/api/s_movies?url=https%3A%2F%2Ftooniboy.xyz%2Fcategory%2Fmovies"
```

```jsonc
{
  "success": true,
  "category": "movies",
  "categoryName": "Movies",
  "results": [ { "id": "123", "title": "Forgotten Island", "url": "/movies/forgotten-island", "poster": "https://…" } ],
  "pagination": {
    "currentPage": 1, "totalPages": 42, "hasNextPage": true, "hasPrevPage": false
  }
}
```

---

### `GET /api/proxy`

Safe same-origin HTML proxy — the catch-all fallback for paths that have no
JSON scraper. Handler: [`api/proxy.js`](api/proxy.js).

- `GET /api/proxy?path=/some/page/` proxies `BASE_URL + /some/page/`
- **Any unmatched path** (`GET /foo/bar`) is rewritten to `/api/proxy?path=/foo/bar`

Only paths on the configured upstream origin are allowed (absolute foreign URLs
and embedded credentials → `400`); upstream request failures → `502`.

```bash
curl "https://<your-host>/api/proxy?path=/contact/"
curl "https://<your-host>/anything/else"   # same thing via the catch-all
```

The response body is the upstream page verbatim (with its `Content-Type`), plus
`Access-Control-Allow-Origin: *` and a 5-minute shared cache on success
(`no-store` on errors).

---

## Anime (AniList + AIOStreams)

Tooniboy's anime pages are flat — one series page, one long episode list. This
pair of routes gives the frontend the shape TMDB (and Tooniboy's own movie
pages) use: **a series with numbered seasons**, where each season is an AniList
entry.

> **Why one AniList entry is one season:** AIOStreams parses `anilist:<id>` ids
> with an optional *episode* only (`^anilist[:-]?(\d+)(?::(\d+))?$`) — there is
> no season slot. Naruto, Shippuden and Boruto are three AniList ids, so three
> seasons; the season list is a graph walk over `PREQUEL`/`SEQUEL` relations.

Metadata comes from AniList (public GraphQL, no key). Playback comes from an
[AIOStreams](https://aiostreams.org) instance — a Stremio addon aggregator —
configured with environment variables:

| Variable | Meaning |
|---|---|
| `AIOSTREAMS_CONFIG` | the configuration id from your AIOStreams instance (**required** for playback) |
| `AIOSTREAMS_INSTANCE` | instance base URL; defaults to a public one |

Without `AIOSTREAMS_CONFIG` the metadata routes still work and the playback
route answers `400` with a `hint` — never a half-broken player.

### `GET /api/anime`

Handler: [`api/anime.js`](api/anime.js). Requires one of `anilist`, `slug` or
`title`.

```bash
curl "https://<your-host>/api/anime?anilist=1735"
curl "https://<your-host>/api/anime?slug=naruto"          # resolved via /api/series + title match
curl "https://<your-host>/api/anime?title=Naruto&year=2002"
curl "https://<your-host>/api/anime?anilist=20&episodes=1"  # just the episode ids

# grid feeds (what #/anime renders before you pick a title)
curl "https://<your-host>/api/anime?popular=1"            # AniList trending
curl "https://<your-host>/api/anime?search=naruto&page=1" # AniList search
```

The grid modes answer a flat card list instead of a tree — enough to render a
poster grid without a second round trip:

```jsonc
{
  "success": true,
  "data": {
    "mode": "popular",              // "popular" | "search"
    "query": null,
    "items": [
      {
        "anilistId": 1735, "id": "anilist:1735", "title": "Naruto: Shippuden",
        "image": "https://…/cover.jpg", "year": 2007, "format": "TV",
        "status": "FINISHED", "episodes": 500, "rating": "8.4",
        "href": "#/anime?anilist=1735"
      }
    ]
  },
  "stats": { "count": 24 }
}
```

```jsonc
{
  "success": true,
  "data": {
    "id": "anilist:1735",
    "anilistId": 1735,
    "pageType": "anime",
    "title": "Naruto: Shippuden",
    "titles": { "romaji": "…", "english": "…", "native": "…" },
    "description": "…", "image": "…", "banner": null,
    "rating": "8.4", "year": 2007, "format": "TV", "status": "FINISHED",
    "genres": ["Action"], "studios": ["Pierrot"],
    "currentSeason": 2,
    "seasons": [
      {
        "number": 1, "anilistId": 20, "title": "Naruto", "format": "TV",
        "year": 2002, "episodes": 220, "announcedEpisodes": 220,
        "airing": false, "image": "…", "isCurrent": false,
        "streamBase": "anilist:20",
        "episodeList": [
          { "number": 1, "title": "Episode 1", "anilistId": 20, "streamId": "anilist:20:1" }
        ]
      }
    ],
    "seasonCount": 3,
    "specials": [ { "anilistId": 16870, "title": "The Last: Naruto the Movie", "format": "MOVIE", "relationType": "SIDE_STORY", "episodes": 1 } ],
    "specialCount": 1,
    "episodes": [ /* episodeList of the visited season */ ],
    "matched": null   // populated only for ?slug= / ?title=
  },
  "stats": { "seasonCount": 3, "specialCount": 1, "totalEpisodes": 1013 }
}
```

**Season rules** — the whole point of the route:

- Mainline = entries reachable through `PREQUEL`/`SEQUEL` **whose format is
  `TV`, `TV_SHORT` or `ONA`**, ordered by start date and numbered `1…N`.
- Everything else reachable from that chain — `MOVIE`, `OVA`, `SPECIAL`, recap,
  spin-off — goes to `specials`, never into the season count.
- Landing on *any* season returns the whole run, with `isCurrent` marking the
  entry you asked for.
- An airing season exposes only the episodes that have aired
  (`nextAiringEpisode.episode - 1`) and keeps `announcedEpisodes` alongside.
- Relation cycles and missing neighbours are survivable: this runs on
  third-party data.
- `?slug=` resolves through `/api/series` for the title/year/episode count, then
  matches AniList by title (season/part/language suffixes stripped). No
  confident match → `404` rather than a wrong series.

### `GET /api/anime?anilist=&episode=`

Playable servers for one episode, via AIOStreams. The id sent upstream is
`anilist:<id>:<episode>` (`/stream/movie/anilist:<id>.json` for movies).

```bash
curl "https://<your-host>/api/anime?anilist=20&episode=1"
```

```jsonc
{
  "success": true,
  "data": {
    "anilistId": 20, "episode": 1, "type": "series", "streamId": "anilist:20:1",
    "needsDebrid": false,
    "servers": [
      {
        "serverNumber": 1, "displayNumber": 1, "name": "[TB+] 1080p Hindi",
        "playback": "stream",            // stream | iframe | null
        "status": "resolved",            // resolved | no-media | torrent
        "src": "https://cdn.example/…/master.m3u8",
        "streamUrl": "https://<your-host>/api/stream?url=…",
        "quality": "1080p", "language": "Hindi", "languages": ["Hindi"],
        "provider": "AIOStreams", "source": "aiostreams"
      }
    ]
  },
  "stats": { "total": 3, "playable": 2, "hindi": 1, "torrents": 1 }
}
```

**How the answer is classified:**

| AIOStreams entry | Emitted as |
|---|---|
| `url` ending `.m3u8/.mpd/.mp4/.webm/.mkv` | `playback: "stream"`, `status: "resolved"`, plus a CORS-safe `streamUrl` |
| `url` (anything else) or `externalUrl` | `playback: "iframe"`, `status: "no-media"` |
| `infoHash` only | `playback: null`, `status: "torrent"` — a browser cannot play a magnet |

Servers are sorted playable-first, **Hindi ahead of other languages**, then by
quality. `needsDebrid: true` means every answer was a torrent: a debrid account
turns those into direct links.

`GET /api/anime?anilist=20&episodes=1` returns the season's episode ids without
any playback lookup.

## Hindi dubs (AnimeSalt)

`animesalt.cx` carries a Hindi / Tamil / Telugu dub catalogue with real player
hosts — the only Hindi source found so far that answers a datacenter **and**
hands out something mountable. It runs the ToroFilm WordPress theme, so it gets
its own routes instead of pretending to be a Tooniboy page.

Two properties shape every answer below:

- **Playback URLs are signed and IP-bound.** The CDN signs the manifest against
  the caller's `remote_addr` (`?md5=…&expires=…`), so a URL fetched by the API is
  only usable by the API. Every resolved source therefore comes back as a
  `/api/stream?url=…` URL — use it verbatim, and do not expect the raw manifest
  to work in a browser.
- **Nothing here is cacheable.** Responses that contain a resolved source are
  `Cache-Control: no-store`; a cached signed URL is a broken URL for the next
  visitor.

The multi-language player on each episode page lists its Hindi/Tamil/Telugu
tracks as base64 JSON whose links sit behind a URL shortener. They are reported
(`status: "gated"`, with their languages) and never advertised as playable.

### `GET /api/hindi` (grid) <a id="get--apihindi-grid"></a>

```bash
curl "https://<your-host>/api/hindi?popular=1"
curl "https://<your-host>/api/hindi?search=naruto&page=1"
```

```jsonc
{
  "success": true,
  "data": {
    "mode": "popular",                       // "popular" | "search"
    "query": null,
    "page": 1,
    "items": [
      {
        "slug": "naruto-shippuden",
        "title": "Naruto Shippuden",
        "href": "#/hindi?slug=naruto-shippuden",
        "url": "https://animesalt.cx/series/naruto-shippuden/",
        "image": "https://image.tmdb.org/t/p/w500/…jpg",
        "year": 2007,
        "source": "animesalt"
      }
    ]
  },
  "stats": { "count": 1, "source": "animesalt" }
}
```

### `GET /api/hindi?title=&season=&episode=` (translate) <a id="get--apihindi-other"></a>

Another catalogue's episode → the AnimeSalt episode that carries it. The two
sites name things differently often enough that swapping the slug blindly would
be wrong, so the match is made and scored here, and a miss is an answer rather
than an error (always `200`).

```bash
curl "https://<your-host>/api/hindi?title=Naruto%3A%20Shippuden&season=19&episode=400"
# → { "matched": …, "episodeSlug": "naruto-shippuden-19x400",
#     "href": "#/hindi/watch?episode=naruto-shippuden-19x400", "score": 100 }
```

When nothing matches:

```jsonc
{
  "success": true,
  "data": {
    "matched": false,
    "query": "Some Other Show",
    "candidates": ["Naruto Shippuden", "Naruto", "Bleach"],
    "href": "#/hindi?search=Some%20Other%20Show"
  },
  "stats": { "matched": 0, "source": "animesalt" }
}
```

`score` is 100 for a normalised title match, 70 for a prefix match, and a token
overlap below that; under 40 the match is rejected. `stats.matched` mirrors
`data.episodeSlug`.

### `GET /api/hindi?slug=&season=` (series) <a id="get--apihindi-series"></a>

```bash
curl "https://<your-host>/api/hindi?slug=naruto-shippuden"
curl "https://<your-host>/api/hindi?slug=naruto-shippuden&season=19"
```

The series page itself only carries the first season; every other season is one
`admin-ajax.php` POST away (`action=action_select_season`), which this route does
for you.

```jsonc
{
  "success": true,
  "data": {
    "slug": "naruto-shippuden",
    "title": "Naruto Shippuden",
    "poster": "https://image.tmdb.org/t/p/w342/…jpg",
    "overview": "Two and a half years after leaving the village…",
    "year": 2007,
    "languages": ["Hindi", "Tamil", "Telugu"],
    "genres": ["Action"],
    "season": 19,
    "seasons": [
      { "number": 1,  "href": "#/hindi?slug=naruto-shippuden&season=1" },
      { "number": 19, "href": "#/hindi?slug=naruto-shippuden&season=19" }
    ],
    "episodes": [
      {
        "number": 400,
        "title": "As a Taijutsu User",
        "image": "https://img.animesalt.cx/images/12032/400.webp",
        "slug": "naruto-shippuden-19x400",
        "season": 19,
        "href": "#/hindi/watch?episode=naruto-shippuden-19x400"
      }
    ]
  },
  "stats": { "seasonCount": 22, "episodeCount": 21, "languages": ["Hindi", "Tamil", "Telugu"], "source": "animesalt" }
}
```

### `GET /api/hindi?episode=` (playback) <a id="get--apihindi-episode"></a>

```bash
curl "https://<your-host>/api/hindi?episode=naruto-shippuden-19x400"
```

```jsonc
{
  "success": true,
  "data": {
    "id": "naruto-shippuden-19x400",
    "seriesSlug": "naruto-shippuden",
    "season": 19,
    "episode": 400,
    "embeds": 2,
    "summary": "1 of 2 source(s) resolved to direct video",
    "tracks": [{ "language": "Hindi", "link": "https://short.icu/…", "gated": true }],
    "servers": [
      {
        "name": "ravok.buzz",
        "src": "https://ravok.buzz/video/9f2c1ab34de5f607",
        "status": "direct",                  // direct | iframe | no-media | gated | unreachable
        "playback": "stream",                // stream | iframe | null
        "streamUrl": "https://<your-host>/api/stream?url=<manifest>&referer=<embed>",
        "hls": true,
        "signed": true,                      // the manifest carries md5+expires
        "languages": ["Hindi", "Tamil"],
        "note": null
      },
      {
        "name": "multi-lang-plyr",
        "src": null,                          // nothing to mount: every track is gated
        "pageUrl": "https://animesalt.cx/episode/naruto-shippuden-19x400/",
        "status": "gated",
        "playback": null,
        "streamUrl": null,
        "languages": ["Hindi", "Tamil"],
        "note": "Language tracks sit behind a URL shortener"
      }
    ]
  },
  "stats": { "total": 2, "playable": 1, "gated": 1, "unreachable": 0, "source": "animesalt" }
}
```

`status` follows the same evidence rule as `/api/episode`: `no-media` is the
host's own answer (it named no source), while `unreachable` describes the machine
that checked and never condemns a host.

Add `&debug=1` to see what the CDN actually answered. Each server gains a
`probe` with the HTTP status, content type, byte count and — in debug mode — a
160-character snippet:

```bash
curl "https://<your-host>/api/hindi?episode=naruto-shippuden-1x1&debug=1"
# → "probe": { "httpStatus": 200, "contentType": "text/html; charset=utf-8",
#              "bytes": 17110, "via": "player-page" }
```

`?verify=1` goes one step further: it fetches the stream URL it just handed out
(its own `/api/stream` proxy) and reports what came back — `httpStatus`,
`contentType`, byte count and the manifest's first line. Only the resolving
machine can answer that, because the signature is bound to its IP:

```bash
curl "https://<your-host>/api/hindi?episode=one-punch-man-1x1&verify=1"
# → "verify": { "ok": true, "contentType": "application/vnd.apple.mpegurl",
#               "firstLine": "#EXTM3U" }
```

`getVideo` is tried first because it is the cheap, structured path. When it stops
answering JSON (as it did in production, returning the CDN's full HTML player
page instead), the page is handed to the repo's generic embed resolver, so a
shape change in the CDN degrades to slower resolution rather than to a dead
source. `probe.via` says which path produced the answer.

### Cloudflare

AnimeSalt sits behind Cloudflare's bot fight on its HTML pages. Residential IPs
pass; datacenter ranges (Vercel, Lambda) may get a challenge, which this route
reports as **502** with `kind: "challenge"` and a `hint`. Fix it by pointing
`ANIMESALT_PROXY` at a Cloudflare Worker that forwards to `ANIMESALT_BASE` —
Workers are never challenged, because they run inside Cloudflare. Both
`https://worker.dev` (path-preserving) and `https://worker.dev/?url={url}`
gateway styles are supported. The CDN is a separate host and is not challenged.

```bash
npm run verify:hindi                     # can THIS machine play AnimeSalt?
node scripts/verify-hindi.mjs naruto-shippuden-1x1
```

## Errors

| Status | When | Body |
|---|---|---|
| `400` | missing/invalid parameter (`q`, `slug`, `path`, `letter`, `cast`, `url`, `type`, `page`), invalid proxy/stream target | `{"success":false,"error":"…"}` |
| `403` | `/api/stream` refused by an upstream anti-bot wall after the automatic retry (also `429`/`503` mirrored from upstream) | `{"success":false,"status":"blocked","blockedBy":"…","error":"…"}` |
| `404` | unknown category (`/category/…`) or cast page | `{"success":false,"error":"Category not found."}` / `"Cast page not found."` |
| `405` | any method other than `GET`/`HEAD`/`OPTIONS` | `{"success":false,"error":"Method not allowed. Use GET."}` |
| `500` | scrape/parse failure (message contains `HTTP <code>` when upstream failed) | `{"success":false,"error":"…"}` |
| `502` | `/api/proxy` or `/api/stream` upstream request failed | `{"success":false,"error":"…"}` |

---

## Development

```bash
npm install
npm test          # node --test — 54 tests across 11 suites, mocked HTML fixtures (no network)
npm run serve     # run the whole API locally without Vercel (0.0.0.0:$PORT, default 3000)
vercel dev        # local dev server (Vercel CLI, uses vercel.json rewrites)
vercel            # deploy
npm run deploy    # alias of `vercel`
```

### Verifying a live deployment

Unit tests prove the parsers, not production reliability. To verify an actual
deployment (upstream site, embed hosts, and playback data included), run the
smoke checker against it:

```bash
npm run smoke -- https://your-app.vercel.app "one piece"
# or against a local instance:
npm run serve & npm run smoke -- http://localhost:3000
```

It walks `/` → `/home` → `/search` → `/series` → `/series/:slug` →
`/episode/:slug` → `/api/embed` → `/api/stream` and reports `PASS`/`WARN`/`FAIL`
per step, including a HEAD probe on the resolved media URL and a CORS/manifest-
rewrite check of the stream proxy. It also asserts every playable URL the API
emits is absolute. Exit code `0` = no failures.

**Changing the target site:** edit `BASE_URL` in [`src/config.js`](src/config.js) —
no other changes needed.

**Project layout:**

```
api/            one Edge handler per endpoint (rewritten onto by vercel.json)
lib/scrape.js   fetchPage()/fetchUrl() — native fetch + browser-like headers
lib/embed.js    embed-chain resolution (nested wrappers → direct media)
lib/helper.js   HTML parsing, media-item & pagination extraction,
                extractScheduleObj() (inline scheduleObj script), json()/guardMethod()
src/config.js   BASE_URL constant
scripts/        serve.mjs (local server) and smoke.mjs (live deployment check)
test/           node:test suites with HTML fixtures (54 tests)
vercel.json     pretty-path rewrites, function limits (1024 MB / 60 s)
```
