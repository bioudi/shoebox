# Shoebox

Self-hosted photo library: upload from the browser, browse a timeline, keep favorites and albums.
Originals are stored untouched as plain files; everything else is derived from them.

## Install

Shoebox runs anywhere Docker runs: a Mac, a Windows PC, a Linux box, a Raspberry Pi or a NAS.
Everything happens in two containers, and your photos stay in one folder you choose.

**You need**

- Docker with Compose (instructions per machine below)
- A 64-bit machine: Intel/AMD (x86-64) or ARM64 (Raspberry Pi 4/5, most recent NAS models,
  Apple Silicon). 32-bit systems aren't supported.
- 1 GB of RAM or more, about 1 GB of disk for the app, and room for your photos
  (plus about 10% for thumbnails)

**Get the code**

The repository is private for now: ask the owner to add your GitHub account as a collaborator.
Then either clone it:

```bash
git clone https://github.com/bioudi/shoebox.git
cd shoebox
```

or, on GitHub, choose **Code → Download ZIP** and unzip it (handy on a NAS without git).

### On a computer (Mac, Windows, Linux)

1. Install Docker:
   - **Mac or Windows:** [Docker Desktop](https://www.docker.com/products/docker-desktop/). Start it
     once and wait until it says it's running.
   - **Linux:** Docker Engine with the Compose plugin. On Ubuntu/Debian:
     `curl -fsSL https://get.docker.com | sh`, then `sudo usermod -aG docker $USER` and log out and back in.
2. In a terminal (PowerShell on Windows), from the `shoebox` folder:

   ```bash
   docker compose up -d --build
   ```

   The first run builds the app and takes a few minutes. Later starts take seconds.
3. Open http://localhost:8080 and create your account.

Photos are stored in the `data` folder inside `shoebox`. To keep them somewhere else (an external
drive, for example), see [Settings](#settings).

### On a NAS

The steps are the same on every brand: get the code onto the NAS, tell Shoebox which folder and user
to use, and start it over SSH. Brand-specific notes follow.

1. **Install Docker** from your NAS's app store (see your brand below) and **turn on SSH**.
2. **Make a folder for Shoebox**, for example a `docker/shoebox` folder on your main volume, and put
   the code in it (git clone over SSH, or upload and unzip the ZIP).
3. **Find your user's ids.** Over SSH, run `id`. Note the numbers after `uid=` and `gid=`.
4. **Create the settings file.** In the shoebox folder:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` and set `SHOEBOX_UID` and `SHOEBOX_GID` to the numbers from step 3. Set
   `SHOEBOX_DATA` to where photos should live, for example `/volume1/photos/shoebox`, and create
   that folder.
5. **Start it:**

   ```bash
   sudo docker compose up -d --build
   ```

   On a NAS the first build can take 5–15 minutes.
6. Open `http://<your-nas-ip>:8080` from any device on your network and create your account.

**Synology** (DSM 7.2+)
- Install **Container Manager** from Package Center. It's available on most Plus-series models
  (Intel/AMD) and some ARM64 models; check yours.
- Turn on SSH in **Control Panel → Terminal & SNMP**.
- Your user's ids are usually `1026` and `100`. Paths look like `/volume1/photos/shoebox`.
- Prefer clicking? In Container Manager, **Project → Create**, point it at the shoebox folder, and it
  picks up `compose.yaml`. You still need the `.env` file from step 4.

**Unraid**
- Install the **Docker Compose Manager** plugin from Community Applications, or use the terminal.
- The ids are `99` and `100` (nobody:users).
- Put `SHOEBOX_DATA` on a pool or disk path such as `/mnt/cache/appdata/shoebox` or
  `/mnt/disk1/photos/shoebox`, **not** `/mnt/user/...`. The database doesn't work reliably through
  Unraid's user-share layer.

**TrueNAS SCALE** (24.10 and later)
- Its **Apps → Install via YAML** screen needs prebuilt images, which Shoebox doesn't publish yet.
  Until then, build over SSH with the steps above, or run Shoebox in a Linux VM on the NAS. iX doesn't
  officially support running Compose from the shell, and a system update may require starting it again.

**QNAP**
- Install **Container Station**, turn on SSH under **Control Panel → Network & File Services → Telnet/SSH**,
  then follow the steps above. Paths look like `/share/Photos/shoebox`.

**Raspberry Pi or home server**
- Use a **64-bit** OS (Raspberry Pi OS 64-bit, Ubuntu Server). A Pi 4 or 5 with 2 GB+ RAM works.
- Install Docker with `curl -fsSL https://get.docker.com | sh`, then `sudo usermod -aG docker $USER`
  and log out and back in.
- Store photos on a USB SSD or hard drive rather than the SD card: SD cards are slow and wear out.
- Your ids are usually `1000` and `1000`, which is the default, so you may not need a `.env` at all.

### Settings

Put these in a `.env` file next to `compose.yaml` (`.env.example` has them all with notes), then run
`docker compose up -d` again.

| Setting | Default | What it does |
|---|---|---|
| `SHOEBOX_PORT` | `8080` | Port to open Shoebox on |
| `SHOEBOX_DATA` | `./data` | Folder for photos, thumbnails and the database |
| `SHOEBOX_UID` / `SHOEBOX_GID` | `1000` / `1000` | User and group that own that folder |

Keep `SHOEBOX_DATA` on a disk attached to the machine running Docker. A network share mounted from
another machine can corrupt the database.

### Using it from your phone and other devices

Any device on the same network can open `http://<ip-of-the-machine>:8080`. To find the IP: on a Mac,
**System Settings → Network**; on Linux or a Pi, `hostname -I`; on a NAS, its dashboard.

**Away from home**, the simplest safe option is [Tailscale](https://tailscale.com): install it on the
machine running Shoebox and on your phone, then open `http://<tailscale-name>:8080`. Don't forward
port 8080 on your router: Shoebox has no built-in HTTPS, so passwords would cross the internet
unencrypted. If you want a public address, put it behind a reverse proxy with HTTPS (Caddy, Traefik,
Synology's reverse proxy).

### Updating

```bash
git pull
docker compose up -d --build
```

Your photos and account are untouched. If you installed from a ZIP, download the new one and copy
its files over the old ones, but **keep your `data` folder and `.env`**.

### Backing up

Everything is in the `SHOEBOX_DATA` folder. For a clean copy, stop the app first:

```bash
docker compose stop api
# copy the data folder to another drive, or let your NAS backup tool do it now
docker compose start api
```

On a NAS, a scheduled snapshot or Hyper Backup (Synology) of that folder works too.

### When something's wrong

| Problem | Fix |
|---|---|
| `port is already allocated` | Something else uses 8080. Set `SHOEBOX_PORT=8090` in `.env`. |
| Page loads but uploads fail, or `permission denied` in the logs | The ids in `.env` don't own `SHOEBOX_DATA`. Check with `id` and `ls -ln`. |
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
- Prebuilt images. Each install builds the app on first run; published multi-arch images would make
  installs (and TrueNAS) a one-line download.
- Encrypted off-site backup (the planned paid feature).
