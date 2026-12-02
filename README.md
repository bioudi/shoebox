# Shoebox

Self-hosted photo library: upload from the browser, browse a timeline, keep favorites and albums.
Originals are stored untouched as plain files; everything else is derived from them.

## Run it

```bash
docker compose up -d --build
```

Open http://localhost:8080 and drop photos or videos anywhere on the page.

| Setting | Default | What it does |
|---|---|---|
| `SHOEBOX_PORT` | `8080` | Port the web app is published on |
| `SHOEBOX_DATA` | `./data` | Host folder for originals, thumbnails and the database |

Put them in a `.env` file next to `compose.yaml` to change them.

On a Linux host, the api container runs as uid 1000, so the data folder must be writable by it:
`mkdir -p data && sudo chown 1000:1000 data`. (Docker Desktop on macOS handles this for you.)

## Develop

```bash
docker compose -f compose.yaml -f compose.dev.yaml up --build
```

Only source files are mounted (`api/src`, `web/src`, `web/server.ts`): the API restarts when they
change and the web app hot-reloads. `node_modules` always comes from the image, so after changing a
`package.json`, rerun with `--build`. The API is also published on http://localhost:3001 for curl.

## Containers

```
browser ──> web (:8080 -> 3000)  ──/api/*──>  api (3001, internal)
            React app, Bun server             Bun, SQLite, sharp, ffmpeg, libheif
                                              └── /data volume
```

- **web** (`web/`): serves the React UI and proxies `/api` to the api container, so the browser
  talks to one origin.
- **api** (`api/`): upload, metadata extraction, thumbnails, timeline, albums. Not published to the host.
  Alpine-based (~360 MB), because Debian's ffmpeg package alone pulls in ~500 MB of GPU and LLVM libraries.
- **Database**: SQLite inside the `/data` volume. It's embedded on purpose: there's no database
  server to run, upgrade or tune.

## What's in /data

```
data/
  shoebox.db            SQLite (WAL mode)
  originals/YYYY/MM/    your files, named by SHA-256, never modified
  thumbs/               480 px thumbnails and 2048 px previews (WebP), can be regenerated
```

**Backing up:** stop the stack (or use `sqlite3 data/shoebox.db ".backup ..."`) and copy `data/`.
That's everything.

## API

| Method | Path | |
|---|---|---|
| `POST` | `/api/assets` | Body is the raw file. Headers: `X-Filename` (URI-encoded), `Content-Type`, optional `X-Last-Modified` (ms). Deduplicates by hash. |
| `GET` | `/api/assets?view=all\|favorites\|trash&album=&cursor=` | Timeline page, newest first |
| `PATCH` | `/api/assets/:id` | `{ favorite?, deleted? }` |
| `POST` | `/api/assets/batch` | `{ ids, favorite?, deleted? }` |
| `GET` | `/api/assets/:id/thumb` `/preview` `/original[?download]` | Media (range requests supported) |
| `GET POST` | `/api/albums` | List / create `{ name, assetIds? }` |
| `GET PATCH DELETE` | `/api/albums/:id` | Read / rename / delete (photos are kept) |
| `POST DELETE` | `/api/albums/:id/assets` | `{ assetIds }` |
| `GET` | `/api/stats` | Counts and bytes |

## How it handles

- **Big files:** uploads stream straight to disk and are hashed on the way, so memory stays around
  100 MB whatever the file size (tested with 3.5 GB). The limit is 8 GB per file; change it with
  `MAX_UPLOAD_BYTES` on the api service. Interrupted uploads are discarded and leave no partial files.
- **Duplicates:** files are hashed; re-uploading the same file is a no-op (or restores it from trash).
- **Dates:** EXIF `DateTimeOriginal` first. Without a recorded offset it's stored as the camera's
  wall-clock time, so it reads the same in every time zone. Videos use their container creation time.
  Files with no metadata fall back to the file's modified date from the browser.
- **iPhone HEIC:** decoded with libheif. **Videos:** poster frame and duration via ffmpeg.
- **Delete** moves to trash. Nothing is permanently deleted yet.

Uploading from the command line:

```bash
curl -X POST -T photo.jpg -H "Content-Type: image/jpeg" -H "X-Filename: photo.jpg" http://localhost:8080/api/assets
```

(`-T` streams the file. `--data-binary @file` would load it all into curl's memory first.)

## Not built yet

- Sign-in. **Don't expose this to the internet** until auth exists; use it on your LAN or over Tailscale.
- Emptying the trash (permanent delete).
- Search, faces, map view, sharing links, mobile app.
- Encrypted off-site backup (the planned paid feature).
