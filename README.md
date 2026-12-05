# Shoebox

Self-hosted photo library: upload from the browser, browse a timeline, keep favorites and albums.
Originals are stored untouched as plain files; everything else is derived from them.

## Install

Shoebox runs on any 64-bit machine with Docker, Intel/AMD (x86-64) or ARM64. Everything happens
in two containers, and your photos stay in one folder you choose.

**You need**

- Docker with Compose. On Mac or Windows, install
  [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it once. On Linux,
  install Docker Engine with the Compose plugin (for example `curl -fsSL https://get.docker.com | sh`).
- 1 GB of RAM or more, about 1 GB of disk for the app, and room for your photos
  (plus about 10% for thumbnails)

### 1. Get the files

You only need [`compose.yaml`](compose.yaml) and, optionally, [`.env.example`](.env.example), in a
folder of their own. Docker downloads the app itself, prebuilt, so there's nothing to compile.

Once the repository is public:

```bash
mkdir shoebox && cd shoebox
curl -fsSLO https://raw.githubusercontent.com/s4tobio/shoebox/main/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/s4tobio/shoebox/main/.env.example
```

**While the repository is private**, two extra steps:

1. Ask the owner to add your GitHub account as a collaborator, then download the two files from the
   GitHub page (open each file, then **Download raw file**), or `git clone` the repository.
2. Let Docker download the private images. On GitHub, go to **Settings → Developer settings →
   Personal access tokens → Tokens (classic)**, create a token with only the `read:packages` scope,
   then run `docker login ghcr.io -u <your-github-username>` and paste the token as the password.
   Once per machine.

### 2. Choose where photos go (optional)

By default everything is stored in a `data` folder next to `compose.yaml`, which suits most setups.
To use another folder or port, copy the settings file and edit it:

```bash
cp .env.example .env
```

If that folder belongs to a user other than uid 1000, set `SHOEBOX_UID` and `SHOEBOX_GID` to its
owner's ids: run `id` as that user, or `ls -ldn <folder>`. See [Settings](#settings).

### 3. Start it

```bash
docker compose up -d
```

(Prefix it with `sudo` if your Docker requires it.) The first start downloads about 200 MB; later
starts take seconds. Open http://localhost:8080, or `http://<machine-ip>:8080` from another device,
and create your account.

**Building from source instead** (to try local changes): clone the repository and run
`docker compose -f compose.yaml -f compose.build.yaml up -d --build`.

### Settings

Put these in a `.env` file next to `compose.yaml` (`.env.example` has them all with notes), then run
`docker compose up -d` again.

| Setting | Default | What it does |
|---|---|---|
| `SHOEBOX_PORT` | `8080` | Port to open Shoebox on |
| `SHOEBOX_DATA` | `./data` | Folder for photos, thumbnails and the database |
| `SHOEBOX_UID` / `SHOEBOX_GID` | `1000` / `1000` | User and group that own that folder |
| `SHOEBOX_VERSION` | `latest` | Image version: `latest` follows main; a release like `1.2` stays put |

Keep `SHOEBOX_DATA` on a disk attached to the machine running Docker. A network share mounted from
another machine can corrupt the database.

### Using it from your phone and other devices

Any device on the same network can open `http://<ip-of-the-machine>:8080`. To find the IP: on a Mac,
**System Settings → Network**; on Linux, `hostname -I`; on Windows, `ipconfig`.

**Away from home**, the simplest safe option is [Tailscale](https://tailscale.com): install it on the
machine running Shoebox and on your phone, then open `http://<tailscale-name>:8080`. Don't forward
the port on your router: Shoebox has no built-in HTTPS, so passwords would cross the internet
unencrypted. If you want a public address, put it behind a reverse proxy with HTTPS, such as Caddy
or Traefik.

### Updating

```bash
docker compose pull
docker compose up -d
```

Your photos and account are untouched. Get the latest `compose.yaml` too now and then, in case
it changed. Never delete your `data` folder or `.env`.

### Backing up

Everything is in the `SHOEBOX_DATA` folder. For a clean copy, stop the app first:

```bash
docker compose stop api
# copy the data folder somewhere safe
docker compose start api
```

Snapshots or scheduled backups of that folder work too.

### When something's wrong

| Problem | Fix |
|---|---|
| `permission denied while trying to connect to the docker API` | Run Docker commands with `sudo`, or add your user to the `docker` group. |
| `port is already allocated` | Something else uses 8080. Set `SHOEBOX_PORT=8090` in `.env`. |
| `api` keeps restarting, or uploads fail with `permission denied` | `SHOEBOX_UID`/`SHOEBOX_GID` don't own `SHOEBOX_DATA`. Compare `id` with `ls -ldn <folder>`. |
| "The api container isn't reachable" | Run `docker compose ps`. If `api` isn't healthy, `docker compose logs api` says why. |
| Forgot your password | `docker compose exec api bun src/cli.ts reset-password <username>` |
| Want to see what's happening | `docker compose logs -f` |

## Accounts and sign-in

- The **first visit** creates the owner account. Once an account exists, setup is closed.
- Sessions last 30 days and renew while you use the app. **Change password** (sidebar) signs out
  your other devices.
- Passwords are hashed with argon2id. Session tokens live in an HttpOnly, SameSite=Lax cookie, and
  only their SHA-256 is stored, so a copied database can't be used to sign in.
- Writes from other websites are blocked (Origin check). After 10 failed sign-ins from one client,
  or 20 for one username, sign-in pauses for 15 minutes.
- Behind HTTPS (a reverse proxy that sets `X-Forwarded-Proto: https`), the cookie is also marked Secure.

**Locked out?** On the machine running Shoebox:

```bash
docker compose exec api bun src/cli.ts reset-password <username>
```

It prints a new password and signs that account out everywhere. `bun src/cli.ts list-users` lists accounts.

## Releases and images

Every push to `main` first installs Shoebox in a clean environment and uses it (account setup,
upload, thumbnail, duplicate detection) with a non-default user id and restrictive file
permissions ([test](.github/smoke-test.sh)). Only if that passes, it publishes `ghcr.io/s4tobio/shoebox-api` and `ghcr.io/s4tobio/shoebox-web` for
amd64 and arm64, tagged `latest`, `main` and `sha-<commit>`
([workflow](.github/workflows/images.yml)). Pushing a tag like `v1.2.3` also publishes `1.2.3`,
`1.2` and `1`. Pull requests are built but not published.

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

Copying this folder backs up everything. See [Backing up](#backing-up).

## API

Every endpoint except `/api/health` and `/api/auth/*` needs a signed-in session cookie.

| Method | Path | |
|---|---|---|
| `GET` | `/api/auth/state` | `{ setupRequired, user }` |
| `POST` | `/api/auth/setup` | `{ username, password }`, first run only |
| `POST` | `/api/auth/login` `/api/auth/logout` | Sign in `{ username, password }` / out |
| `POST` | `/api/auth/password` | `{ current, next }` |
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
curl -c cookies.txt -H "Content-Type: application/json" -d '{"username":"you","password":"…"}' http://localhost:8080/api/auth/login
curl -b cookies.txt -X POST -T photo.jpg -H "Content-Type: image/jpeg" -H "X-Filename: photo.jpg" http://localhost:8080/api/assets
```

(`-T` streams the file. `--data-binary @file` would load it all into curl's memory first.)

## Not built yet

- More than one account (family members, per-person libraries). For now there's a single owner account.
- Built-in HTTPS. To reach it from outside your home, put it behind Tailscale or a reverse proxy
  with HTTPS (Caddy, Traefik). Don't expose plain HTTP to the internet: passwords would travel unencrypted.
- Emptying the trash (permanent delete).
- Search, faces, map view, sharing links, mobile app.
- Encrypted off-site backup (the planned paid feature).
