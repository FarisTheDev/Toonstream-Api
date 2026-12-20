# Build prompt v2 — "ToonsWorld" anime streaming site **with accounts, chat, friends, achievements**

Copy everything below into the other AI as a single message. Nothing in this file is a real secret — values are supplied through environment variables.

---

Build **ToonsWorld**: a dark-themed anime & cartoon streaming site (public catalogue + player) **with a full account/social layer** — profiles, verified gold tick, achievements, profile icons, friends, direct chat, and a live inbox. Deploy target: **Cloudflare Pages + Pages Functions** (static frontend + Worker routes), **Neon Postgres** for all account/social data, **Cloudinary** for image uploads.

This has **two parts**. Part A must work completely before Part B is started.

---

# PART A — Public streaming site

## A1. Stack

- **Vite + React 18 + TypeScript**, `react-router-dom`, `hls.js`, CSS Modules or Tailwind.
- Frontend builds to `dist/`; backend logic lives in `functions/api/[[path]].ts` (Pages Functions). No other server.
- `public/_redirects`:
  ```
  /*  /index.html  200
  ```
- `.nvmrc` = `20`. Build command `npm run build`, output `dist`.

## A2. Content API (already deployed — do not modify it)

Base: `https://toonstreamapi-six.vercel.app` (HTTPS only). Every response is `{ success: true, data, stats }` or `{ success: false, error }`. Sends `Access-Control-Allow-Origin: *`.

| Purpose | Request |
|---|---|
| Homepage | `GET /home` |
| Search | `GET /api/search?q=<q>&page=<n>` |
| Browse A–Z | `GET /api/letter?letter=<A-Z>&page=<n>` |
| Series | `GET /api/series?slug=<slug>` |
| Episode + servers | `GET /api/episode?slug=<slug>` |
| Catalogues | `GET /api/catalog?type=series|movies&page=<n>` |
| Category | `GET /api/category?path=<path>&page=<n>` |
| Cast | `GET /api/cast?cast=<name>&page=<n>` |
| Resolve embed | `GET /api/embed?url=<enc>&json=1` |
| Media proxy | `GET /api/stream?url=<enc>` |

Only `GET`. Never call the upstream site directly.

Key shapes:

```ts
type MediaItem = { id?: string; title: string; image: string; rating?: string | null;
  url: string; categories?: { name: string; url: string }[]; year?: string | null;
  contentType?: 'series' | 'movies' };

// GET /api/episode?slug=
type Server = {
  serverNumber: number; displayNumber: number; name: string; isActive: boolean;
  originalSrc: string;
  src: string;
  status: 'resolved' | 'no-media' | 'dead' | 'unreachable' | 'timeout' | 'blocked' | 'direct';
  playback: 'stream' | 'iframe' | 'download' | null;   // ← how to play it
  streamUrl: string | null;                            // only when playback === 'stream'
  language?: string; quality?: string;
};
```

`navigation.previousEpisode`, `navigation.nextEpisode`, `episodes[].url` and `MediaItem.url` are **site-relative paths** (`/episode/one-piece-1x5/`, `/series/one-piece`). Extract the last path segment as the slug for your own routes.

## A3. Playback rules (non-negotiable)

```ts
switch (server.playback) {
  case 'stream':   playWithHls(server.streamUrl!); break;   // hls.js, native HLS on Safari
  case 'iframe':   setFrameSrc(server.src); break;          // <iframe> player
  case 'download': showDownloadLink(server.src); break;
  default:         hideServer(server);                      // dead/parked
}
```

- Never give `src` to `<video>`; never give an `iframe` URL to hls.js.
- Iframe: 16:9 container, `allow="autoplay; fullscreen; encrypted-media; picture-in-picture"`, `allowfullscreen`, `loading="lazy"`, `referrerpolicy="no-referrer-when-downgrade"`. Try `sandbox="allow-scripts allow-same-origin allow-presentation allow-forms allow-popups"`; if a host renders blank, drop `sandbox`.
- Default server: `isActive`, else first `stream`, else first `iframe`.
- `/api/episode` takes 5–15 s (it resolves every server): skeleton player, per-server resolving state, cached per slug.
- Iframe that never loads → after 8 s show "Open in new tab" link to `src`.
- Never show a blank player; always render an error card with the other servers.

## A4. Public pages

`/` (hero + latest rows + weekly schedule + A–Z), `/search?q=`, `/browse`, `/series/:slug` (season tabs + episode grid), `/watch/:slug` (player + server picker + prev/next + episode list), `/movies`, `/movies/:path`, `/category/*`, `/cast/:name`, `*` → themed 404.

Design: bg `#0b0817`, surface `#161024`, text `#e8e6f0`, muted `#9a93b3`; violet→cyan accent (`#a855f7` → `#22d3ee`) used sparingly (active nav, primary button, active server chip). 2:3 poster cards, 12 px radius, `1px solid rgba(255,255,255,.08)`, hover lift, rating badge, language chips. Mobile-first, 2→3→5→6 columns, sticky blurred header, skeletons not spinners, lazy images with fallback, `prefers-reduced-motion` respected, keyboard accessible, Lighthouse ≥ 90 mobile.

---

# PART B — Accounts, profiles, social

## B1. Architecture (Cloudflare Pages + Functions + Neon)

- All Part B logic lives in **Pages Functions** under `functions/api/**` (Hono is allowed and recommended).
- Database: **Neon Postgres** via `@neondatabase/serverless` (HTTP driver — works in the Workers runtime; do **not** use `pg` or TCP sockets).
- Images: **Cloudinary** — server-signed uploads only (signature generated in the Function; the API secret never reaches the browser).
- Everything is **same-origin** (`/api/...`) so no CORS config is needed.
- Frontend stays a static SPA; all state comes from `/api/*`.

### Environment variables (set in Cloudflare Pages → Settings → Environment variables; never in code, never committed)

| Variable | Used for |
|---|---|
| `DATABASE_URL` | Neon pooled connection string (`sslmode=require`) |
| `AUTH_SECRET` | HMAC key for session tokens + CSRF tokens |
| `CLOUDINARY_CLOUD_NAME` | image uploads |
| `CLOUDINARY_API_KEY` | signed upload signature |
| `CLOUDINARY_API_SECRET` | signature (server only) |
| `CLOUDINARY_FOLDER` | e.g. `toonsworld` |

Provide `.env.example` with **empty** placeholders and a `.gitignore` that excludes `.env`, `.env.*`, `.dev.vars`, `node_modules`, `dist`. Never log or return these values.

## B2. Security rules (must all hold)

1. Passwords hashed with **PBKDF2-SHA256, ≥ 210 000 iterations**, random 16-byte salt (Web Crypto; no native bcrypt in Workers). Store `algo$iterations$salt$hash`.
2. Sessions: random 32-byte token, stored **hashed** in `sessions`; delivered as an `httpOnly; Secure; SameSite=Lax; Path=/` cookie. Sign/verify a companion HMAC value with `AUTH_SECRET`. Idle expiry 30 days, rotation on login.
3. **CSRF**: double-submit token (cookie + `X-CSRF-Token` header) required on every mutating request.
4. All SQL is **parameterized** — never string-concatenated. Use a single `sql` helper.
5. Validate every input server-side: lengths, allowed characters for `username` (`^[a-z0-9_]{3,20}$`), email format, message ≤ 2000 chars, bio ≤ 300 chars.
6. Rate limits (per IP + per user, in Postgres): login 10/15 min, signup 5/hour, messages 30/min, friend requests 20/hour, uploads 20/hour. Return `429` with a friendly message.
7. Uploads: server signs `folder`, `timestamp`, and a `transformation` for avatars (`c_fill,g_face,w_512,h_512`); reject anything > 5 MB; only allow `image/*`.
8. Never expose other users' emails. Public profile shows `username`, `display_name`, `avatar_url`, `bio`, `is_verified`, `created_at`, stats.
9. Authorization checks on every route: you may only edit your own profile, read conversations you belong to, accept requests addressed to you.
10. Audit log table for admin actions (verify, unverify, delete message).

## B3. Database schema (Postgres — create via `db/schema.sql` and `npm run db:push`)

```sql
users(
  id uuid pk default gen_random_uuid(),
  email citext unique not null,
  username citext unique not null,
  display_name text not null,
  password_hash text not null,
  bio text default '',
  avatar_url text,
  banner_url text,
  role text not null default 'user',        -- 'user' | 'moderator' | 'owner'
  is_verified boolean not null default false, -- gold tick
  verified_reason text,                     -- 'owner' | 'staff' | 'creator' | 'achievement'
  is_banned boolean not null default false,
  last_seen_at timestamptz,
  created_at timestamptz default now()
)

sessions(id uuid pk, user_id uuid fk, token_hash text, expires_at timestamptz, created_at, ip text, user_agent text)
profiles? -- not needed: profile fields live on users
user_favorites(user_id, item_type 'series'|'movie', slug, title, image, created_at)
watch_progress(user_id, episode_slug, series_slug, position_sec, duration_sec, updated_at)
follows(follower_id, following_id, created_at)                 -- one-way follow
friend_requests(id, from_user_id, to_user_id, status 'pending'|'accepted'|'declined'|'cancelled', created_at, responded_at)
friendships(user_a uuid, user_b uuid, created_at, primary key(user_a,user_b))  -- store with a<b
blocks(blocker_id, blocked_id, created_at)

conversations(id uuid, kind 'dm', user_a, user_b, last_message_at, unique(user_a,user_b))
messages(id uuid, conversation_id fk, sender_id fk, body text, created_at, edited_at, deleted_at)
conversation_reads(conversation_id, user_id, last_read_at, primary key(conversation_id,user_id))

achievements(id serial pk, code text unique, name text, description text, icon text, tier int, points int)
user_achievements(user_id, achievement_code, unlocked_at, progress int, primary key(user_id,achievement_code))

notifications(id uuid, user_id fk, type text, actor_id uuid null, payload jsonb, read_at timestamptz, created_at)
                               -- type: friend_request | friend_accept | new_message |
                               --       achievement | verification | system

reports(id uuid, reporter_id, target_type, target_id, reason, status, created_at)
audit_log(id uuid, actor_id, action, target, meta jsonb, created_at)
```

Indexes on `messages(conversation_id, created_at desc)`, `notifications(user_id, created_at desc)`, `friend_requests(to_user_id, status)`, `friendships(user_a)`, `friendships(user_b)`.

## B4. Owner account (seed)

Create `db/seed.ts` (idempotent) that inserts exactly one owner:

- `email`: `faris@gmail.com`
- `username`: `faris`
- `display_name`: `Faris </>`
- `role`: `owner`, `is_verified`: `true`, `verified_reason`: `owner`
- password: read from env `OWNER_PASSWORD` (if unset, generate a random one and **print it once** to the console; never hardcode a password in the repo).

The owner sees an **Admin** area: verify/unverify users, ban/unban, view reports, view audit log, delete messages. Everyone else sees no admin UI.

## B5. Gold tick (Instagram-style verification)

- `users.is_verified` renders a **gold badge** (filled seal with a check, `#F5C33B`) directly after the display name, at the same optical size as the text; tooltip/aria-label "Verified".
- Rules: owner/staff are verified permanently; verification is granted in the Admin area and can be revoked. Achievements never grant the tick — they grant badges.
- Show the tick in: profile header, chat headers, message rows, friend lists, search results, comment-free lists — anywhere a username appears.

## B6. Profiles & icons

- `/u/:username`: banner (optional), round avatar with ring (gold ring when verified), `display_name` + tick, `@username`, bio, join date, counters (friends, episodes watched, achievements, follower count), **favorites** row, **achievements** grid, friends preview, "Add friend" / "Message" / "Following" buttons, and — for the owner — profile settings.
- `/settings`: display name, bio, avatar upload (Cloudinary signed upload → save `avatar_url`), banner upload, email change (requires password), password change, privacy toggles (who can message me: everyone / friends), delete account.
- **Profile icons**: built-in avatar set (`/public/avatars/*.svg`, 12+ distinct icons) selectable in onboarding and settings, plus Cloudinary uploads. Avatar fallback: deterministic colored initial circle from the username hash.
- New users pick an avatar and display name during signup (2-step onboarding).

## B7. Friends

- `POST /api/friends/request {username}` → creates pending request + notification to the target.
- `POST /api/friends/respond {requestId, action:'accept'|'decline'}` → creates friendship both ways, notification to requester.
- `DELETE /api/friends/:username` → unfriend. `POST /api/blocks/:username` → block (hides each other, cancels requests, blocks messages).
- `/friends`: tabs **Friends / Requests (in/out) / Blocked**, search box over your friends, per-row actions, live-updating request badge in the header.
- Only friends (or everyone, per privacy setting) can DM.

## B8. Chat

- `/messages` → conversation list with avatar, name, tick, last message preview, unread count, relative time; sorted by `last_message_at`.
- `/messages/:username` → thread: sticky header (avatar, name, tick, "view profile"), message bubbles (mine accent-tinted right, theirs surface-tinted left), day separators, auto-scroll with "jump to latest" when scrolled up, timestamp on hover, optimistic send, retry on failure, typing… optional.
- `POST /api/messages {to, body}` → creates/reuses the DM conversation, inserts message, emits a `new_message` notification to the recipient, bumps `last_message_at`.
- Read receipts: `POST /api/conversations/:id/read`; show "Seen" on your last message (optional but preferred).
- Rules: blocked users cannot message; non-friends cannot unless privacy allows; message length 1–2000; strip control chars; render as **plain text only** (no HTML/Markdown) to prevent XSS; rate-limit and soft-throttle duplicates.
- Empty states: "No conversations yet — find a friend to start chatting."

## B9. Inbox / notifications

- `/inbox`: list of grouped notifications with icon per type (friend request, friend accepted, new message, achievement unlocked, verification, system), actor avatar, one-line summary, relative time, unread dot; clicking navigates to the right place; "Mark all read".
- Header bell shows **unread count badge**; clicking opens a dropdown with the last 8 items and "View all".
- `GET /api/notifications?before=&limit=20`, `POST /api/notifications/read {ids|all}`.
- Notification rows are created **server-side inside the same transaction** as the action that caused them.

## B10. Achievements

Seed ~20 achievements with codes, e.g.: `first_login`, `profile_complete`, `first_friend`, `five_friends`, `first_message`, `chatty` (100 messages), `first_unlock`… streaming-related: `first_episode` (watch any), `binge_5` (5 episodes in a day), `series_finisher` (complete a season), `night_owl` (watch after 1 am), `early_bird`, `explorer` (3 different categories), `critic` (10 ratings if added), `collector` (10 favorites), `social_butterfly` (10 friends), `verified_member`, `one_year` (account age 1 year).

- `user_achievements` stores progress; unlock writes a `notifications` row (`type='achievement'`) and returns the unlocked achievement so the UI can toast it: "Achievement unlocked — Night Owl 🦉".
- Achievements page: grid of cards, locked ones greyed with progress bar (`3/10`), unlocked show date and points; total points badge on profile.
- Trigger evaluation server-side on the relevant events (watch progress POST, friendship created, message sent, favorite added) — never trust the client.

## B11. Live updates (inbox + chat + friend requests)

Workers cannot hold state, so implement **SSE with a polling fallback**:

- `GET /api/stream/events` returns `text/event-stream` (Workers support streaming responses). It emits events for the current user: `notification`, `message`, `friend_request`, `achievement`, plus a `ping` every 25 s. Each event's data is a small JSON envelope `{ type, id, at }`; the client then fetches the authoritative record via `/api/*` (never trust SSE payload for state).
- Implementation: loop reading new rows for that user (`SELECT … WHERE id > lastSeen`) every 5 s inside the stream, max 60 s per connection, then close and let `EventSource` reconnect. Authenticate via the session cookie; terminate early on `request.signal.aborted`.
- Client: one shared `EventSource` in a React context; on error, fall back to `setInterval` polling every 15 s. Update badges, conversation lists and toasts from the same event bus. Do not open more than one stream per tab.

## B12. New frontend routes

`/login`, `/signup` (2-step with avatar pick), `/u/:username`, `/settings`, `/friends`, `/inbox`, `/messages`, `/messages/:username`, `/achievements`, `/admin` (owner only). Header gains: search, bell with unread badge, avatar menu (profile, friends, messages, settings, logout). Logged-out users see "Log in / Sign up"; the site is fully browsable without an account.

## B13. Frontend data layer additions

- `useSession()` → `GET /api/auth/me` (cached, invalidated on login/logout).
- `useInbox()`, `useUnread()`, `useConversation(username)` hooks built on the shared event bus.
- All mutations send `X-CSRF-Token`; on `401` clear session state and redirect to `/login?next=…`.
- Optimistic UI for sending messages, friend actions and read-all.

## B14. Functions API surface (implement exactly these paths)

```
POST /api/auth/signup      { email, username, password, display_name, avatar }
POST /api/auth/login       { email|username, password }
POST /api/auth/logout
GET  /api/auth/me
PATCH /api/auth/profile    { display_name?, bio?, avatar_url?, banner_url? }
PATCH /api/auth/password   { current, next }
GET  /api/users/:username          public profile + stats + achievements + favorites
GET  /api/users/search?q=          username/display_name search (limit 10)
POST /api/upload/sign              → { cloudName, apiKey, timestamp, signature, folder, transformation, uploadUrl }
GET  /api/friends                  friends + incoming/outgoing requests
POST /api/friends/request          { username }
POST /api/friends/respond          { requestId, action }
DELETE /api/friends/:username
POST /api/blocks/:username
GET  /api/conversations
GET  /api/conversations/:username/messages?before=&limit=30
POST /api/messages                 { to, body }
POST /api/conversations/:id/read
GET  /api/notifications
POST /api/notifications/read       { ids?: string[]; all?: boolean }
GET  /api/achievements             catalogue + my progress
POST /api/watch/progress           { episodeSlug, seriesSlug, positionSec, durationSec }  → may unlock achievements
GET  /api/stream/events            (SSE)
# admin (role in {owner, moderator})
GET  /api/admin/users?q=           PATCH /api/admin/users/:id { is_verified?, is_banned?, role? }
GET  /api/admin/reports            GET /api/admin/audit
```

All return `{ success: true, data }` / `{ success: false, error }` with proper status codes (`400`, `401`, `403`, `404`, `409`, `429`, `500`).

## B15. Deployment (Cloudflare Pages)

1. Repo connected to Pages; build command `npm run build`, output `dist`, **Functions directory `functions/`** (Pages auto-detects it).
2. Add all environment variables from B1 in the Pages dashboard for **Production and Preview**.
3. `npm run db:push` (applies `db/schema.sql`) and `npm run db:seed` (owner account) against `DATABASE_URL` — run locally or as a one-off script, never from the browser.
4. Ensure `_routes.json` excludes static assets from Functions so pages stay free:
   ```json
   { "version": 1, "include": ["/api/*"], "exclude": [] }
   ```
5. Verify after deploy: signup → login → upload avatar → add friend → send message → inbox badge updates **without reload** → achievement toast fires → owner account shows gold tick and `/admin` works.

## B16. Definition of done

- [ ] A brand-new visitor can browse and watch an episode with `stream` servers (Moly etc.) and `iframe` servers, with no account, and never sees a blank player.
- [ ] Signup/login/logout work; session survives reload; cookies are `httpOnly`; CSRF enforced.
- [ ] Owner account `faris@gmail.com` / `@faris` / `Faris </>` exists with a gold tick and admin panel.
- [ ] Profile: avatar upload (Cloudinary, signed), built-in icon picker, bio, stats, achievements, favorites.
- [ ] Friends: request → accept/decline → unfriend → block, with badges updating live.
- [ ] Chat: 1:1 threads, unread counts, optimistic sends, read receipts, plain-text safety.
- [ ] Inbox: typed notifications, unread badge, live arrival via SSE (and polling fallback if SSE fails).
- [ ] ≥ 15 achievements with progress tracking, toast on unlock, no client-side trust.
- [ ] Zero secrets in the repo or client bundle; `.env.example` only; `.gitignore` covers `.env*` and `.dev.vars`.
- [ ] README documents setup, env vars, db push/seed, deploy steps, and the playback `playback` branching in 3 lines.
- [ ] Mobile layout clean at 360 px; Lighthouse ≥ 85 with the player loaded.

Deliver the complete runnable project — every file, no `TODO`s, no missing routes.
