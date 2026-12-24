# toon_stream_api — API Documentation

A scraping/metadata API for a cartoon & anime streaming site. It is deployed as **Vercel Edge Functions** (one function per route under `api/`), fetches pages from the configured upstream site (`src/config.js`), parses the HTML, and returns **JSON**.

- **Runtime:** Vercel Edge (`export const config = { runtime: 'edge' }` in every handler)
- **Upstream target:** `BASE_URL` in [`src/config.js`](src/config.js) (currently `https://tooniboy.xyz`)
- **Methods:** `GET` / `HEAD` (`OPTIONS` is answered for CORS preflight; anything else → `405`)
- **CORS:** every response carries `Access-Control-Allow-Origin: *`
- **Caching:** `200` responses get `Cache-Control: public, s-maxage=300, stale-while-revalidate=600`; errors get `no-store`
- **Limits:** functions run with 1024 MB and a 60 s max duration (`vercel.json`); upstream fetches time out after 30 s (8–10 s per embed hop; 25 s for the stream proxy)

---

## Contents

- [Response conventions](#response-conventions)
- [Shared object shapes](#shared-object-shapes)
- [Endpoints](#endpoints)
  - [`GET /`](#get--) — site meta
  - [`GET /home`](#get--home) — homepage
  - [`GET /search/:query`](#get--searchquery) — search
  - [`GET /series/:slug`](#get--seriesslug) — series detail
  - [`GET /episode/:slug`](#get--episodeslug) — episode detail + servers
  - [`GET /movies/:path`](#get--moviespath) — movie detail + video options
  - [`GET /series`](#get--series) — series listing
  - [`GET /movies`](#get--movies) — movies listing
  - [`GET /letter/:letter`](#get--letterletter) — browse by letter
  - [`GET /cast/:cast`](#get--castcast) — browse by cast member
  - [`GET /category/:path*`](#get--categorypath) — category listing
  - [`GET /api/catalog`](#get--apicatalog) — series/movies catalog
  - [`GET /api/embed`](#get--apiembed) — embed/iframe resolver
  - [`GET /api/stream`](#get--apistream) — CORS media/HLS proxy
  - [`GET /api/scrape`](#get--apiscrape) — page chrome (menu/footer/schedule…)
  - [`GET /api/extra`](#get--apiextra) — extended page chrome
  - [`GET /api/s_movies`](#get--apis_movies) — scrape a category URL
  - [`GET /api/proxy`](#get--apiproxy) — same-origin HTML proxy
- [Errors](#errors)
- [Development](#development)

---

## Response conventions

Most endpoints return an envelope like this:

```jsonc
{
  "success": true,
  "data":  { /* endpoint-specific payload */ },
  "stats": { /* counters, convenient for UI badges */ }
}
```

A few endpoints return flatter bodies (noted per endpoint). Errors always look like:

```jsonc
{ "success": false, "error": "Human-readable message" }
```

Unless documented otherwise, `GET /api/<handler>` is the underlying function and the
pretty paths in the tables below are `vercel.json` rewrites onto it. Both work —
the rewrite maps path segments onto query params (e.g. `/search/naruto` →
`/api/search?q=naruto`), so you can always call the `/api/...` form with explicit
query parameters (useful for pagination).

**CORS & methods:** every response carries `Access-Control-Allow-Origin: *`.
`GET` and `HEAD` are allowed; `OPTIONS` is answered directly (preflight echoes
the requested headers, `Access-Control-Max-Age: 86400`), so browser apps can call
the API cross-origin without a proxy of their own.

---

## Shared object shapes

### Media item

Used by search results, listings, "latest" rows, cast/category pages, etc.
Fields come from `parseMediaItem()` in [`lib/helper.js`](lib/helper.js):

```jsonc
{
  "id": "post-123",              // "post-<n>" or a slug fallback
  "title": "One Piece",
  "image": "https://…/poster.jpg",
  "imageAlt": "One Piece",
  "rating": "8.7",               // TMDB/IMDb string, or null
  "url": "/series/one-piece",    // upstream path (also /movies/… or /episode/…)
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

Returned by every paginated endpoint (via `scrapePagination()`):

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

```jsonc
{ "name": "Action", "url": "/category/action/" }
```

---

## Endpoints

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

---

### `GET /home`

Homepage bundles. Handler: [`api/home.js`](api/home.js).

```bash
curl https://<your-host>/home
```

```jsonc
{
  "success": true,
  "data": {
    "baseUrl": "https://tooniboy.xyz",
    "scrapedAt": "2026-12-19T…Z",
    "featured":       [ { "title": "…", "image": "…", "searchUrl": "…", "srcset": null } ],
    "latestEpisodes": [ {
      "title": "…",
      "episodeNumber": { "season": 2, "episode": 5, "full": "2x5" },
      "image": "…", "imageAlt": "…", "url": "/episode/…", "timeAgo": ""
    } ],
    "latestSeries":   [ /* Media item */ ],
    "latestMovies":   [ /* Media item */ ],
    "schedule": {
      "monday": [ { "time": "20:00", "show": "…", "note": "NEW EPISODE" } ],
      "tuesday": [], "wednesday": [], "thursday": [], "friday": [], "saturday": [], "sunday": []
    },
    "alphabetNav": [ { "letter": "A", "url": "…", "active": false } ]
  },
  "stats": {
    "featuredCount": 0, "latestEpisodesCount": 0, "latestSeriesCount": 0,
    "latestMoviesCount": 0, "scheduleCount": 0, "scheduleItemsCount": 0, "alphabetNavCount": 0
  }
}
```

> The weekly `schedule` keeps all seven weekday keys even when the upstream page publishes no schedule (empty arrays).
> On the current theme the entries are not in the HTML DOM at all — the
> `SCHEDULE / TIMING` widget hydrates client-side from an inline
> `const scheduleObj = {…}` script tag, which the parser reads directly
> (`extractScheduleObj` in [`lib/helper.js`](lib/helper.js)). The legacy
> tab-pane markup remains supported as a fallback.

---

### `GET /search/:query`

Full-text search. Handler: [`api/search.js`](api/search.js) (`?q=` & `?page=`).

| Param | Where | Notes |
|---|---|---|
| `q` / `:query` | path or query | required — search terms |
| `page` | query | integer ≥ 1, default `1` |

```bash
curl https://<your-host>/search/naruto
curl https://<your-host>/api/search?q=naruto&page=2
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

### `GET /series/:slug`

Series detail with seasons and episode lists. Handler: [`api/series.js`](api/series.js) (`?slug=`).

Episode rows are matched tolerantly (any class order, `AxB` / `SxE` /
"Episode N" labels, season/episode numbers in the URL, per-season containers),
so re-ordered markup no longer drops seasons. Every advertised season appears in
`seasons` — with an empty `episodes` array if its episodes are not on the page —
and seasons that lazy-load from their own page (linked from the season tabs) are
fetched and merged automatically.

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
    "requestedSeasons": [1, 2, …],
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

Episode detail with playable servers, sibling episodes and navigation. Handler:
[`api/episode.js`](api/episode.js) (`?slug=`).

> This is the heaviest endpoint: it resolves each server's iframe through
> [`/api/embed`](#get--apiembed) and may fetch the parent series page to backfill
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
      "seriesPage":      "…/series/…/  | null"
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
        "src": "https://…/embed-resolved",  // resolved embed URL (falls back to originalSrc)
        "status": "resolved",               // resolved | no-media | dead | unreachable | timeout | direct
        "streamUrl": "https://<your-host>/api/stream?url=…"  // CORS-safe media proxy URL, or null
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

When the page only exposes download links (instead of embed iframes), each server
instead looks like: `{ serverNumber, displayNumber, name, targetId, isActive, language, languages: [], quality: "1080p", originalSrc, src, status: "direct", streamUrl: null }`.

**Playing servers in the browser:** when `streamUrl` is set, hand it to your
player instead of `src` — it routes through [`/api/stream`](#get-apistream) and
is the only form that works with hls.js/fetch (raw stream hosts usually send no
`Access-Control-Allow-Origin`). When `streamUrl` is `null`, `src` is either a
wrapper embed page or a plain download link: try `src` in an `<iframe>`/`<video>`,
or call [`/api/embed`](#get-apiembed) to re-resolve.

---

### `GET /movies/:path`

Movie detail with video options, comments and related movies. Handler:
[`api/movies.js`](api/movies.js) (`?path=` — the movie slug, i.e. the last URL segment).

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
        "src": "https://<your-host>/api/embed?url=…"   // resolver URL — call with json=1 to get stream_url for hls.js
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

### `GET /series`

Paginated series listing. Handler: [`api/series_page.js`](api/series_page.js).
Also: `GET /series/page/:page` → `?page=N`, or `/api/series_page?page=N` directly.

```bash
curl https://<your-host>/series
curl https://<your-host>/series/page/2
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
  "stats": {
    "seriesCount": 20, "randomSeriesCount": 10, "currentPage": 2, "totalPages": 57
  }
}
```

---

### `GET /movies`

Paginated movies listing. Handler: [`api/movies_page.js`](api/movies_page.js).
Also: `GET /movies/page/:page` → `?page=N`, or `/api/movies_page?page=N` directly.

> Note: the upstream `/movies/` listing is broken (HTTP 500), so this route scrapes
> the upstream `/category/movies/` listing instead.

```bash
curl https://<your-host>/movies
curl https://<your-host>/movies/page/3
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
  "stats": {
    "moviesCount": 20, "randomMoviesCount": 10, "currentPage": 3, "totalPages": 42
  }
}
```

---

### `GET /letter/:letter`

Browse titles starting with a letter. Handler: [`api/letter.js`](api/letter.js).

| Param | Where | Notes |
|---|---|---|
| `letter` | path | `A`–`Z` or `0-9` (case-insensitive) |
| `page` | query | optional, integer ≥ 1 — or use `/letter/:letter/page/:page` |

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
  "stats": {
    "resultsCount": 20, "seriesCount": 18, "moviesCount": 2, "alphabetNavCount": 27
  }
}
```

---

### `GET /cast/:cast`

Titles featuring a cast member. Handler: [`api/cast.js`](api/cast.js).
Aliases: `/cast_tv/:cast` (both accept `/page/:page`); or `/api/cast?cast=…&page=…`.

The cast name is slugified (`"Mayumi Tanaka"` → `mayumi-tanaka`) and fetched from
the upstream `/cast_tv/<slug>/` pages.

```bash
curl https://<your-host>/cast/mayumi-tanaka
curl https://<your-host>/api/cast?cast=Mayumi%20Tanaka&page=2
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
  }
}
```

---

### `GET /category/:path*`

Any upstream category listing (multi-segment paths supported). Handler:
[`api/category.js`](api/category.js) (`?path=` & `?page=`).

```bash
curl https://<your-host>/category/action
curl https://<your-host>/category/movies/anime/page/2
curl https://<your-host>/api/category?path=action&page=2
```

> This endpoint returns a flatter envelope than the others.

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

Returns `404` with `{"success":false,"error":"Category not found."}` when the
upstream category does not exist.

---

### `GET /api/catalog`

Generic series/movies catalog in one endpoint. Handler: [`api/catalog.js`](api/catalog.js).

| Param | Default | Notes |
|---|---|---|
| `type` | `series` | `series` or `movies` |
| `page` | `1` | integer ≥ 1 |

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

### `GET /api/embed`

Resolves an embed/hosting page to its actual playable URL. Handler:
[`api/embed.js`](api/embed.js), shared logic in [`lib/embed.js`](lib/embed.js).

| Param | Notes |
|---|---|
| `url` | **required** — the embed page URL (URL-encoded). Absolute, protocol-relative, or site-relative (resolved against the configured site). |
| `json` | `1` to get JSON instead of a redirect |
| `trid`, `trtype` | optional; forwarded onto the resolved URL (also read from `url`'s own query) |

Resolution handles lazy-loaded iframes (`data-src`/`data-lazy-src`/`data-embed`),
HTML entities and JS escapes in srcs, relative/protocol-relative URLs (resolved
against the embed page), direct media URLs (`file`/`sources` entries such as
`.mp4`/`.m3u8`) found in inline scripts, and **nested embed chains** — when the
first iframe is itself another wrapper page, it is followed (up to 3 hops) until
streamable media is found. All emitted URLs are absolute.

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
  "status": "resolved",  // resolved | no-media | dead | unreachable
  "iframe_src": "https://cdn.example/player/abc",   // first player iframe, or null
  "video_url": "https://cdn.example/stream.mp4",    // best direct media, or null
  "stream_url": "https://<your-host>/api/stream?url=https%3A%2F%2F…", // CORS-safe proxy for video_url, or null
  "media_urls": ["https://cdn.example/stream.mp4"], // all media URLs found (absolute)
  "redirect_target": "https://cdn.example/stream.mp4",
  "result": { /* same six fields, kept for compatibility */ }
}
```

`status` lets consumers skip servers that cannot play: **`resolved`** (direct
media found), **`no-media`** (page loaded but nothing streamable — typically
JS-only players), **`dead`** (the page says the video is expired/removed or the
domain is parked/for sale), **`unreachable`** (host did not respond). Episode
servers carry the same `status` per server (`direct` for download links).
`stream_url` is the CORS-safe playback URL for `video_url` — prefer it in
browser players (see [`/api/stream`](#get-apistream)).

Without `json=1` the response is a **302 redirect** to `redirect_target`
(direct media first — what players can actually play — else the player iframe,
else the original page). All responses carry `Access-Control-Allow-Origin: *`,
so browser players can call this endpoint directly; `OPTIONS` is answered for
CORS preflight.

---

### `GET /api/stream`

CORS media proxy — fetches a stream server-side and re-serves it with
`Access-Control-Allow-Origin: *`, so browser players work against hosts that
send no CORS headers. Handler: [`api/stream.js`](api/stream.js).

| Param | Notes |
|---|---|
| `url` | **required** — absolute media URL (URL-encoded): `.m3u8` / `.ts` / `.mp4` / `.m4s` / `.aac` / `.mp3` / `.vtt` / … |

HLS manifests (`.m3u8`) are **rewritten**: every URI inside — segment lines,
variant playlists, and `URI="…"` attributes on `#EXT-X-KEY` / `#EXT-X-MAP` /
`#EXT-X-MEDIA` — is rewritten to route back through `/api/stream`, so the whole
tree (segments, keys, subtitles) loads cross-origin once playback starts here.
Binary media (`.ts`/`.mp4`/…) is streamed through unchanged; request `Range`
headers are forwarded so seeking works. Typical use:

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

The `stream_url` / `streamUrl` fields on [`/api/embed`](#get-apiembed) and
episode servers are pre-built URLs of exactly this form.

Rails (this is not an open proxy): http(s) only, no embedded credentials,
loopback/private/link-local/metadata hosts are rejected (SSRF guard), and the
target must look like a media resource (`.m3u8/.ts/.mp4/…` extension or an
`/hls/manifest/playlist` path) — arbitrary HTML pages return `400`.

---

### `GET /api/scrape`

Parses the "chrome" of a page: navigation menu, footer links, weekly schedule and
sidebar random lists. Handler: [`api/scrape.js`](api/scrape.js).

| Param | Notes |
|---|---|
| `section` | optional filter: `menu`/`1`, `footer`/`2`, `schedule`/`3`, `randomSeries`/`4`, `randomMovies`/`5` |
| `s` | optional search query (scrapes the search results page instead of `/home`) |

```bash
curl "https://<your-host>/api/scrape"                    # everything
curl "https://<your-host>/api/scrape?section=menu"       # just the menu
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

Invalid `section` values return `400` with an `availableSections` list.

---

### `GET /api/extra`

Extended page-chrome parser (superset of `/api/scrape`). Handler:
[`api/extra.js`](api/extra.js).

| Param | Notes |
|---|---|
| `section` | `menu`/`1`, `footer`/`2`, `schedule`/`3`, `randomSeries`/`4`, `randomMovies`/`5`, `logo`, `copyright`, `metadata` |
| `s` | optional search query |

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

With `section`, `data` holds just that section. Note this endpoint caches with
`Cache-Control: public, max-age=300`.

---

### `GET /api/s_movies`

Scrapes any full category/listing URL and returns a compact result list.
Handler: [`api/s_movies.js`](api/s_movies.js).

| Param | Notes |
|---|---|
| `url` | **required** — full URL of a listing page to scrape |

```bash
curl "https://<your-host>/api/s_movies?url=https%3A%2F%2Ftooniboy.xyz%2Fcategory%2Fmovies"
```

```jsonc
{
  "success": true,
  "category": "movies",
  "categoryName": "Movies",
  "results": [ { "id": "123", "title": "Forgotten Island", "url": "/movies/forgotten-island", "poster": "https://…/island.jpg" } ],
  "pagination": {
    "currentPage": 1, "totalPages": 42, "hasNextPage": true, "hasPrevPage": false
  }
}
```

---

### `GET /api/proxy`

Safe same-origin HTML proxy — the catch-all fallback for paths that have no JSON
scraper. Handler: [`api/proxy.js`](api/proxy.js).

- `GET /api/proxy?path=/some/page/` proxies `BASE_URL + /some/page/`
- **Any unmatched path** (`GET /foo/bar`) is rewritten to `/api/proxy?path=/foo/bar`

Only paths on the configured upstream origin are allowed (no absolute foreign URLs,
no credentials) — anything else is `400`. Upstream failures return `502`.

```bash
curl "https://<your-host>/api/proxy?path=/contact/"
curl "https://<your-host>/anything/else"   # same thing via the catch-all
```

The response body is the upstream page verbatim (with its `Content-Type`), plus
`Access-Control-Allow-Origin: *` and a 5-minute shared cache on success.

---

## Errors

| Status | When | Body |
|---|---|---|
| `400` | missing/invalid parameter, invalid proxy path | `{"success":false,"error":"…"}` |
| `404` | unknown upstream category (`/category/…`) | `{"success":false,"error":"Category not found."}` |
| `405` | any method other than `GET`/`HEAD`/`OPTIONS` | `{"success":false,"error":"Method not allowed. Use GET."}` |
| `500` | scrape/parse failure (message contains `HTTP <code>` when upstream failed) | `{"success":false,"error":"…"}` |
| `502` | proxy upstream request failed | `{"success":false,"error":"Upstream request failed: …"}` |

---

## Development

```bash
npm install
npm test          # node --test (mocked HTML fixtures, no network)
npm run serve     # run the whole API locally without Vercel (PORT=3000)
vercel dev        # local dev server
vercel            # deploy a preview
npm run deploy:prod   # deploy production
```

### Deploying (merged code must actually ship)

Merging a pull request only updates the repository. Production
(`https://toon-stream-api.vercel.app`) is updated by **one** of these:

1. **Automatic (preferred)** — `.github/workflows/deploy.yml` deploys
   production on every push to `main`. Enable it once by adding three
   repository secrets (Settings → Secrets and variables → Actions):

   | Secret | Where to get it |
   | --- | --- |
   | `VERCEL_TOKEN` | <https://vercel.com/account/tokens> → Create |
   | `VERCEL_ORG_ID` | run `vercel link` locally, read `.vercel/project.json` |
   | `VERCEL_PROJECT_ID` | same file |

   Until the secrets exist the workflow *skips* (it never fails the build).

2. **Vercel Git integration** — Project → Settings → Git → make sure the repo
   is connected and **Production Branch = `main`**, then redeploy from the
   Deployments tab.

3. **Manual from a checkout with the Vercel CLI logged in** —
   `npm run deploy:prod`.

Always confirm what production is actually serving — the response should echo
the current upstream site in `baseUrl` (`https://tooniboy.xyz`):

```bash
curl -s https://toon-stream-api.vercel.app/home | head -c 200
```

### Verifying a live deployment

Unit tests use mocked HTML fixtures — they prove the parsers, not production
reliability. To verify an actual deployment (upstream site, embed hosts, and
playback data included), run the smoke checker against it:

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

### Anime seasons from AniList, playback from AIOStreams

Tooniboy lists anime as one flat episode run. `GET /api/anime` reshapes that
into the TMDB/Tooniboy-catalogue shape — a series with numbered seasons — using
AniList as the id spine (one AniList entry == one season, which is exactly the
id shape AIOStreams parses) and an AIOStreams instance for playback.

```bash
curl "http://localhost:3000/api/anime?anilist=1735"            # seasons + episodes
curl "http://localhost:3000/api/anime?slug=naruto"             # Tooniboy slug → AniList
curl "http://localhost:3000/api/anime?anilist=20&episode=1"    # servers for one episode
```

Metadata needs nothing but the public AniList GraphQL API. **Playback needs two
environment variables** (names only — see `.env.example`):

| Variable | Where it comes from |
|---|---|
| `AIOSTREAMS_CONFIG` | the configuration id your AIOStreams instance gives you |
| `AIOSTREAMS_INSTANCE` | optional; defaults to a public instance |

Without them `/api/anime` still returns seasons and episodes; only the playback
call answers `400` with a hint, and the frontend says so instead of showing a
black player. Servers are normalised into the same `servers[]` shape the
Tooniboy episode route already emits — `playback: "stream" | "iframe"`, a
CORS-safe `streamUrl`, `quality`, and `languages` with **Hindi sorted first**.
An `infoHash`-only answer is reported as `status: "torrent"` rather than being
dressed up as a player, and `needsDebrid` flags an all-torrent response.

In the frontend, `#/anime` is the way in — AniList trending plus a title search
(`/api/anime?popular=1`, `?search=`) — and `#/anime?anilist=<id>` shows the
season selector and episode grid. `#/anime/watch?anilist=<season>&ep=<n>` plays
it through the same player as everything else. Two entry points exist beyond the
nav item: every Tooniboy series page links to **Seasons & episodes (AniList)**,
and every Tooniboy episode page has an **AIOStreams sources** panel that resolves
that exact `series-SxE` slug to an AniList season + episode and jumps there.

### Hindi dubs, with a player that actually resolves

AniList tells you a Hindi dub exists; it cannot play one. `GET /api/hindi` is a
second, independent source for the dub catalogue itself — `animesalt.cx`, which
runs the ToroFilm WordPress theme and lists Hindi/Tamil/Telugu audio per season.

```bash
curl "http://localhost:3000/api/hindi?popular=1"                       # dub catalogue
curl "http://localhost:3000/api/hindi?search=naruto"                   # search it
curl "http://localhost:3000/api/hindi?slug=naruto-shippuden&season=19" # seasons + episodes
curl "http://localhost:3000/api/hindi?episode=naruto-shippuden-19x400" # resolved servers
```

This source behaves differently from Tooniboy in two ways that matter:

- **Its manifests are signed against the caller's IP** (`?md5=…&expires=…` on the
  CDN). A URL fetched by the API only works for the API, so every resolved
  source is returned as a `/api/stream?url=…` proxy URL and must be used
  verbatim. It also means the proxy, not the visitor, is what has to be able to
  reach the CDN — a visitor whose ISP resets the CDN still gets video.
- **Its Hindi/Tamil/Telugu tracks are shortener-gated** on the source site. They
  are reported as `status: "gated"` with their languages (demoted, never hidden)
  instead of being dressed up as playable.

No key is needed. Two optional variables, names only (see `.env.example`):

| Variable | Why |
|---|---|
| `ANIMESALT_BASE` | sites in this space rotate domains; the host is configuration |
| `ANIMESALT_PROXY` | a Cloudflare Worker to use if this deployment's IP gets a bot-fight challenge |

**Every Tooniboy page hands off to it**, so anime playback is not Tooniboy-only:
a series page links to `#/hindi?slug=<slug>`, and an episode page grows an
**AnimeSalt · Hindi dub** panel that asks `/api/hindi?title=&season=&episode=` to
translate that exact episode into the Hindi catalogue — reporting the match
instead of guessing, and falling back to a search when there is none. The
AIOStreams player offers the Hindi search too.

In the frontend, **Hindi** in the nav (`#/hindi`) is the dub catalogue with a
search box, `#/hindi?slug=<series>&season=<n>` is the season + episode view, and
`#/hindi/watch?episode=<slug-SxE>` plays it in the same player as everything
else. A link that carries a foreign title — `#/hindi?title=Naruto%3A%20Shippuden&season=19&episode=400`
— is resolved through the translate mode before the view renders, so a link
copied out of the player lands on the episode rather than on a search box.

### When the API says no

Three failures are reported differently on purpose, because each has its own
next step: a **429** means AniList is rate-limiting this deployment's IP (it
clears in about a minute, and the page says so), a **400 with
`No AIOStreams configuration`** means the stream service was never configured
(so the player screen offers the Tooniboy players and the AnimeSalt catalogue
instead of an empty box), and everything else is a genuine error with the API's
own words. The Anime tree used to be awaited with no `catch` at all, which left
its skeleton shimmering forever — indistinguishable from loading. `npm run verify:hindi` answers the only question that matters before
trusting it in production: *can this machine resolve and fetch the manifest?*

### Pointing playback at your own AIOStreams

Public instances decide which stream types they allow — the ElfHosted one
disables plain `http`, which is the only kind a browser plays without a debrid
account. `docs/self-host-aiostreams.md` is the runbook for running it on a VPS
instead: install, expose it, prove it with `curl`, then set `AIOSTREAMS_CONFIG`
and `AIOSTREAMS_INSTANCE`.

### Verifying that players actually *play*

The smoke check proves the API resolves servers. It cannot prove a person sees
video: an embed that answers `200` can still be an empty shell, and a host that
plays on your ISP can be dead on someone else's. `scripts/verify-players.mjs`
closes that gap by asking a real browser.

```bash
npm i -D puppeteer                  # once; downloads a matching Chrome
npm run verify:players              # the 6 newest episodes, every server
npm run verify:players -- --limit 20 --write-dead
npm run verify:players -- --slug one-piece-1x1 --slug naruto-1x1
```

Per server it reports one verdict — `playing`, `direct media`, `media in page`,
`loaded, no media`, `empty page`, `unreachable`, `HTTP nnn` — with a screenshot
in `verify-out/` and a machine-readable `verify-out/report.json`. A cross-origin
embed only counts as `playing` when it actually requests an HLS playlist,
segment or media file, which is the one signal a black rectangle cannot fake.
Exit code `0` means every sampled episode had at least one working server.

**No browser available?** `--backend node` follows each embed's redirect chain
without Chrome. It is decisive for a host that answers `500` or an empty page,
and merely suggestive for players that build their source in JavaScript.

**Closing the loop.** `--write-dead` writes the hosts that failed on their own
evidence into [`site/dead-hosts.json`](site/dead-hosts.json); the frontend reads
that file on load, ranks those hosts behind every host known to work, and makes
automatic failover walk past them. Nothing is hidden — a demoted server stays
selectable, because a host that refuses one network may serve another. Only the
host's own answers are recorded: `404`/`410` and `5xx` (except `503`) and empty
pages. Connection resets and anti-bot walls are deliberately left out, since
those describe the machine that ran the check.

### Serving a frontend from Cloudflare Pages (`site/` + `functions/`)

`site/index.html` is a complete frontend for this API. It calls **`/proxy/*`**
on its own origin instead of the Vercel host, relayed by
[`functions/proxy/[[path]].js`](functions/proxy/[[path]].js):

| | direct to Vercel | through `/proxy/*` |
|---|---|---|
| upstream scrapes | one per visitor per path | one per 5 min per path (edge cache) |
| upstream slow/down | visitor sees an error | last good payload (1 h stale window) |
| CORS / mixed content | relies on the API's `*` header | same origin |
| debug | — | `x-tw-proxy: HIT \| MISS \| STALE` |

Only `/home` and the seven read-only `/api/*` routes the page uses are
forwarded — it is not an open proxy. Video bytes are **not** proxied: `streamUrl`
and iframe players still load from their own hosts in the browser, so a Worker
never spends CPU on media.

Deploy: Cloudflare Pages → **Connect to Git** (Pages Functions are not available
with drag-and-drop uploads) → output directory `site`, no build command, no
framework. `site/_routes.json` keeps the function off static assets. If the
proxy is ever missing (static-only hosting, or opening the file from `file://`),
the page falls back to the Vercel API automatically.

**Project layout:**

```
api/            one Edge handler per endpoint (rewritten onto by vercel.json)
lib/scrape.js   fetchPage()/fetchUrl() — native fetch + browser-like headers
lib/embed.js    embed-chain resolution (nested wrappers → direct media)
lib/helper.js   HTML parsing, media-item & pagination extraction, json()/guardMethod()
src/config.js   BASE_URL constant
site/           single-file frontend (index.html) + _routes.json
functions/      Cloudflare Pages Function: /proxy/* edge-cached relay
scripts/        serve.mjs (local server) and smoke.mjs (live deployment check)
test/           node:test suites with HTML fixtures
vercel.json     pretty-path rewrites, function limits (1024 MB / 60 s)
```
