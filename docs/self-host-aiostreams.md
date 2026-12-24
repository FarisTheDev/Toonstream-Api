# Self-hosting AIOStreams on your own VPS

Why bother: on a public instance the **owner** decides which stream types are
allowed. The ElfHosted one disables plain `http` streams — the only kind a
browser can play without a paid debrid account — so a config made there answers
with a `🚫 Removal Reasons` row and `{"streams":[]}`. On your own box, that list
is yours. You also get AIOStreams' own torrent and usenet engines, which means
**no debrid account is required**.

Official docs, if something here drifts: <https://aiostreams.org/getting-started/deployment/>

---

## 1. What the box needs

| | |
|---|---|
| Docker + Compose | `curl -fsSL https://get.docker.com \| sh` |
| RAM | 512 MB runs it; 1 GB is comfortable |
| Disk | a few hundred MB (images + SQLite) |
| Port | 3000 internally — never expose it raw if you can avoid it |

---

## 2. Install

```bash
mkdir -p ~/aiostreams && cd ~/aiostreams
curl -O https://raw.githubusercontent.com/Viren070/AIOStreams/main/compose.yaml
curl -o .env  https://raw.githubusercontent.com/Viren070/AIOStreams/main/.env.sample
```

Two lines have to be filled in — `BASE_URL` and `SECRET_KEY`. A third,
`DATABASE_URI`, ships already set to `sqlite://./data/db.sqlite`, which is what
you want (the `./data` volume in the compose file is where it lives). Everything
else in `.env.sample` is commented out and is better set from the dashboard:

```bash
# in .env
BASE_URL=https://aiostreams.example.com
SECRET_KEY=<64 hex chars — openssl rand -hex 32>
DATABASE_URI=sqlite://./data/db.sqlite
```

Keep `SECRET_KEY` somewhere safe. It encrypts every configuration URL the
instance has ever issued, and it **cannot be changed** after first run — a new
key makes every existing config undecryptable.

If you are starting with a bare IP, use `BASE_URL=http://YOUR_IP:3000` for now —
you can change it after adding a domain, and `SECRET_KEY` must **not** change
(it encrypts every config URL already handed out).

```bash
docker compose up -d
docker compose logs -f aiostreams     # wait for "listening on 3000"
```

**If `BASE_URL` comes out as `http://:3000`**, the host-grabbing `curl` answered
nothing — some providers block `ifconfig.me`, and a minimal image may not have
`curl` at all. Get the address another way:

```bash
wget -qO- https://icanhazip.com          # or: curl -s https://api.ipify.org
ip -4 addr show scope global | grep -oP '(?<=inet\s)\d+(\.\d+){3}'
```

If `ip` reports a private address (`10.`, `172.16–31.`, `192.168.`), the box is
behind NAT and the address you need is the public one on your provider's
dashboard. An IPv6-only box needs brackets: `BASE_URL=http://[2001:db8::1]:3000`.

Then fix the line and **recreate** the container — `docker compose up -d` alone
will not re-read a changed `.env`:

```bash
sed -i "s|^BASE_URL=.*|BASE_URL=http://REAL_IP:3000|" .env
docker compose up -d --force-recreate aiostreams
```

Configurations minted while `BASE_URL` was wrong carry that broken base — delete
them and save again once it is right.

Data lives in `/app/data` (SQLite, no database needed) — keep the `./data` volume.

---

## 3. Two ways to expose it

**A. IP and port (works today).** Open 3000 in the firewall:

```bash
ufw allow 3000/tcp
```

ToonsWorld can use this immediately, because **our API fetches the manifest
server-side** — no browser, no mixed content, no HTTPS requirement. What you
lose is installing it in Stremio or the AIOStreams app, which both require HTTPS
for anything outside `localhost`.

**B. Domain + Caddy (do this eventually).** A free DuckDNS subdomain is enough:

```bash
# /etc/caddy/Caddyfile
aiostreams.example.com {
    reverse_proxy localhost:3000
}
```

```bash
apt install -y caddy && systemctl reload caddy
```

Caddy gets the certificate itself. Then in `.env`, set
`BASE_URL=https://aiostreams.example.com`, `docker compose up -d` again, and
**regenerate the config URL** — a config minted for `http://IP:3000` carries that
base in its links.

> Bind the container to `127.0.0.1:3000:3000` once the reverse proxy is in place,
> and close the firewall port again.

---

## 4. Configure it for ToonsWorld

Open `/stremio/configure`:

1. **Services** — nothing. Leave every debrid and usenet row off unless you are
   actually paying for one.
2. **Options → stream types.** This is the reason you self-hosted: make sure
   `http` is **allowed**. If it is disabled you will see the same
   `🚫 Removal Reasons` row the ElfHosted instance gives you, and the site will
   have nothing to mount.
3. **Languages** — add **Hindi** alongside English, and leave **strict language
   filtering off**. Most Hindi dub rips are tagged `Dubbed`/`Multi`/`Unknown`,
   and strict mode deletes exactly those. Our API floats Hindi to the top itself
   (`stats.hindi`) — but only for streams it is actually given.
4. **Addons** — for anime, Torrentio/Comet/MediaFusion plus SeaDex are the useful
   ones. Anything that returns only torrents needs either a debrid account or
   this instance's own torrent engine; without one, results arrive as
   `torrent` rows that a browser cannot play.
5. **Formatter** — keep the default (Tamtaro). The description text is where our
   parser reads `hindi`/`hin` from; a "minimalist" formatter that strips audio
   tags makes Hindi ranking blind.
6. **TMDB key** — needed for id translation and catalog metadata; free from
   <https://www.themoviedb.org/settings/api>. Without it, `anilist:` lookups can
   come back empty even when the addons work.
7. **Save** with a password, then copy the config URL from **Save & Install**.

---

## 5. Prove it before wiring it

Run these **on the VPS**, where the instance is reachable:

```bash
CFG='<uuid-or-uuid/blob>'
curl -s "http://localhost:3000/stremio/$CFG/manifest.json" | head -c 300; echo
curl -s "http://localhost:3000/stremio/$CFG/stream/series/anilist:113415:1.json" | head -c 600; echo
```

What you want: a manifest with `"idPrefixes"` including `anilist`, and a
`{"streams":[…]}` list with real entries. What you do **not** want:

- `{"streams":[{"name":"🚫 Removal Reasons", …}]}` → the stream type is disabled
  (step 4.2).
- `{"streams":[]}` → the addons have nothing for that id; usually the TMDB key or
  a missing anime addon.

Episode ids use AniList numbering: `anilist:<id>:<episode>`, where **one AniList
entry is one season** — Jujutsu Kaisen S2 is `anilist:145064:1`, not
`anilist:113415:25`.

---

## 6. Point ToonsWorld at it

Vercel → Settings → Environment Variables:

| Name | Value |
|---|---|
| `AIOSTREAMS_CONFIG` | `<uuid>` — or the whole `…/stremio/<uuid>/manifest.json` URL, both are accepted |
| `AIOSTREAMS_INSTANCE` | `https://aiostreams.example.com` (or `http://YOUR_IP:3000` for now) |

Redeploy — env changes do not hot-apply. Then:

```bash
curl -s "https://toonstreamapi-six.vercel.app/api/anime?anilist=113415&episode=1" | head -c 600
```

`data.servers[]` should carry the rows, `stats.hindi` the Hindi count, and
`stats.downloads` the `.mkv` links (which are downloads, not players — no browser
demuxes Matroska).

---

## 7. Things that will bite

- **Torrentio and other `strem.fun` addons 403 on some datacenter ranges**
  (Oracle especially). Workaround is a VPN sidecar:

  ```
  ADDON_PROXY=http://gluetun:8080
  ADDON_PROXY_CONFIG=*:false,*.strem.fun:true
  ```

- **Bandwidth.** If you let our player proxy `.m3u8`/`.mp4` through
  `/api/stream`, the video flows through Vercel — 100 GB/month disappears fast.
  Direct links (the API's `src`) avoid that entirely.

- **Your server's IP joins the swarm** the moment the built-in torrent engine is
  used, and so does the traffic. That is the trade for not paying for debrid.

- **Anyone who finds the address can mint configurations on it.** If you expose
  it publicly, set `AIOSTREAMS_AUTH` (accounts) and
  `AIOSTREAMS_AUTH_REQUIRED=1` so the config page needs a login.

- **Updating** is two commands:

  ```bash
  docker compose pull aiostreams && docker compose up -d aiostreams
  ```
