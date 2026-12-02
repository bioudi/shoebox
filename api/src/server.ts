import { join } from "node:path";
import { config } from "./config";
import { db, toApi, type AssetRow } from "./db";
import { cleanTmp, HttpError, ingest, thumbPath } from "./media";
import {
  checkOrigin, checkRateLimit, clearFailures, createSession, currentUser, destroyOtherSessions,
  destroySession, recordFailure, requireUser, setPassword, userCount, validateCredentials,
  validatePassword, verifyPassword,
} from "./auth";

await cleanTmp();

const json = (data: unknown, status = 200) => Response.json(data, { status });
const now = () => new Date().toISOString();

function getAsset(id: string) {
  const a = db.query<AssetRow, [string]>("SELECT * FROM assets WHERE id = ?").get(id);
  if (!a) throw new HttpError(404, "That photo doesn't exist.");
  return a;
}

function getAlbum(id: string) {
  const album = db.query<{ id: string; name: string; created_at: string }, [string]>(
    "SELECT * FROM albums WHERE id = ?",
  ).get(id);
  if (!album) throw new HttpError(404, "That album doesn't exist.");
  return album;
}

/**
 * Timeline listing, newest first, paged with a (taken_at, id) cursor so new uploads
 * don't shift pages the browser has already loaded.
 */
function listAssets(url: URL) {
  const view = url.searchParams.get("view") ?? "all";
  const album = url.searchParams.get("album");
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 200), 500);
  const cursor = url.searchParams.get("cursor");

  const where: string[] = [];
  const params: (string | number)[] = [];
  let from = "assets a";

  if (view === "trash") where.push("a.deleted_at IS NOT NULL");
  else where.push("a.deleted_at IS NULL");
  if (view === "favorites") where.push("a.favorite = 1");
  if (album) {
    from += " JOIN album_assets aa ON aa.asset_id = a.id AND aa.album_id = ?";
    params.push(album);
  }
  if (cursor) {
    const [takenAt, id] = JSON.parse(Buffer.from(cursor, "base64url").toString());
    where.push("(a.taken_at < ? OR (a.taken_at = ? AND a.id < ?))");
    params.push(takenAt, takenAt, id);
  }

  const rows = db.query<AssetRow, (string | number)[]>(
    `SELECT a.* FROM ${from} WHERE ${where.join(" AND ")} ORDER BY a.taken_at DESC, a.id DESC LIMIT ?`,
  ).all(...params, limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    assets: page.map(toApi),
    nextCursor: rows.length > limit && last
      ? Buffer.from(JSON.stringify([last.taken_at, last.id])).toString("base64url")
      : null,
  };
}

function listAlbums() {
  return db.query(`
    SELECT al.id, al.name, al.created_at AS createdAt, COUNT(a.id) AS count,
      (SELECT a2.id FROM album_assets aa2 JOIN assets a2 ON a2.id = aa2.asset_id
        WHERE aa2.album_id = al.id AND a2.deleted_at IS NULL ORDER BY a2.taken_at DESC LIMIT 1) AS coverId
    FROM albums al
    LEFT JOIN album_assets aa ON aa.album_id = al.id
    LEFT JOIN assets a ON a.id = aa.asset_id AND a.deleted_at IS NULL
    GROUP BY al.id ORDER BY al.created_at DESC
  `).all();
}

function fileResponse(path: string, contentType: string, immutable: boolean) {
  const file = Bun.file(path);
  return new Response(file, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": immutable ? "private, max-age=31536000, immutable" : "private, no-cache",
    },
  });
}

async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "The request body must be JSON.");
  }
}

type Req<P> = Request & { params: P };

/** Wraps a route: error handling, cross-site check and, unless `public`, a signed-in user. */
function handle<P extends Record<string, string>>(
  fn: (req: Req<P>) => Response | Promise<Response>,
  opts: { public?: boolean } = {},
) {
  return async (req: Req<P>) => {
    try {
      checkOrigin(req);
      if (!opts.public) requireUser(req);
      return await fn(req);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: "Something failed on the server. Check the api container logs." }, 500);
    }
  };
}

const server = Bun.serve({
  port: config.port,
  maxRequestBodySize: config.maxUpload,
  idleTimeout: 255,
  routes: {
    "/api/health": () => json({ ok: true }),

    // ---- accounts ----
    "/api/auth/state": handle((req) => {
      const user = currentUser(req);
      return json({ setupRequired: userCount() === 0, user });
    }, { public: true }),

    /** First run only: creates the owner account. Refused once any account exists. */
    "/api/auth/setup": {
      POST: handle(async (req) => {
        const input = await body<{ username?: unknown; password?: unknown }>(req);
        const { username, password } = validateCredentials(input.username, input.password);
        const hash = await Bun.password.hash(password);
        const id = crypto.randomUUID();
        // Check and insert in one transaction so two simultaneous setups can't both succeed.
        db.transaction(() => {
          if (userCount() > 0) throw new HttpError(409, "Shoebox is already set up. Sign in instead.");
          db.run("INSERT INTO users VALUES (?, ?, ?, ?)", [id, username, hash, now()]);
        })();
        const user = { id, username };
        return Response.json({ user }, { status: 201, headers: { "Set-Cookie": createSession(user, req) } });
      }, { public: true }),
    },

    "/api/auth/login": {
      POST: handle(async (req) => {
        const { username, password } = await body<{ username?: unknown; password?: unknown }>(req);
        if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
          throw new HttpError(400, "Enter your username and password.");
        }
        checkRateLimit(req, username);
        const user = await verifyPassword(username.trim(), password);
        if (!user) {
          recordFailure(req, username);
          throw new HttpError(401, "That username and password don't match.");
        }
        clearFailures(req, username);
        return Response.json({ user }, { headers: { "Set-Cookie": createSession(user, req) } });
      }, { public: true }),
    },

    "/api/auth/logout": {
      POST: handle((req) => Response.json({ ok: true }, { headers: { "Set-Cookie": destroySession(req) } }), { public: true }),
    },

    "/api/auth/password": {
      POST: handle(async (req) => {
        const user = requireUser(req);
        const { current, next } = await body<{ current?: unknown; next?: unknown }>(req);
        if (typeof current !== "string" || !(await verifyPassword(user.username, current))) {
          throw new HttpError(400, "Your current password isn't right.");
        }
        validatePassword(next);
        await setPassword(user.id, next);
        destroyOtherSessions(user.id, req);
        return json({ ok: true });
      }),
    },

    "/api/stats": handle(() => json(db.query(`
      SELECT COUNT(*) FILTER (WHERE deleted_at IS NULL) AS assets,
             COUNT(*) FILTER (WHERE deleted_at IS NULL AND kind = 'video') AS videos,
             COALESCE(SUM(size) FILTER (WHERE deleted_at IS NULL), 0) AS bytes,
             COUNT(*) FILTER (WHERE deleted_at IS NOT NULL) AS trashed
      FROM assets`).get())),

    "/api/assets": {
      GET: handle((req) => json(listAssets(new URL(req.url)))),
      /**
       * The request body is the file itself (not multipart), so it can be streamed to disk.
       * Headers: X-Filename (URI-encoded), Content-Type, optional X-Last-Modified (ms).
       */
      POST: handle(async (req) => {
        const rawName = req.headers.get("x-filename");
        if (!rawName || !req.body) throw new HttpError(400, "Send the file as the request body with an X-Filename header.");
        let filename: string;
        try { filename = decodeURIComponent(rawName); } catch { filename = rawName; }
        filename = filename.split(/[\\/]/).pop()!.slice(0, 255) || "upload";
        const declared = Number(req.headers.get("content-length") ?? 0);
        if (declared > config.maxUpload) {
          throw new HttpError(413, `This file is larger than the ${Math.round(config.maxUpload / 1024 ** 3)} GB upload limit.`);
        }
        const { status, asset } = await ingest({
          body: req.body,
          filename,
          mime: (req.headers.get("content-type") ?? "").split(";")[0]!.trim(),
          lastModified: Number(req.headers.get("x-last-modified") ?? 0),
        });
        return json({ status, asset: toApi(asset) }, status === "created" ? 201 : 200);
      }),
    },

    "/api/assets/:id": {
      GET: handle((req) => json(toApi(getAsset(req.params.id)))),
      PATCH: handle(async (req) => {
        const asset = getAsset(req.params.id);
        const patch = await body<{ favorite?: boolean; deleted?: boolean }>(req);
        if (patch.favorite !== undefined) db.run("UPDATE assets SET favorite = ? WHERE id = ?", [patch.favorite ? 1 : 0, asset.id]);
        if (patch.deleted !== undefined) db.run("UPDATE assets SET deleted_at = ? WHERE id = ?", [patch.deleted ? now() : null, asset.id]);
        return json(toApi(getAsset(asset.id)));
      }),
    },

    /** Bulk favorite / trash / restore, used by multi-select. */
    "/api/assets/batch": {
      POST: handle(async (req) => {
        const { ids, favorite, deleted } = await body<{ ids: string[]; favorite?: boolean; deleted?: boolean }>(req);
        if (!Array.isArray(ids) || ids.length === 0) throw new HttpError(400, "Pass the photo ids to change.");
        db.transaction(() => {
          for (const id of ids) {
            if (favorite !== undefined) db.run("UPDATE assets SET favorite = ? WHERE id = ?", [favorite ? 1 : 0, id]);
            if (deleted !== undefined) db.run("UPDATE assets SET deleted_at = ? WHERE id = ?", [deleted ? now() : null, id]);
          }
        })();
        return json({ updated: ids.length });
      }),
    },

    "/api/assets/:id/thumb": handle((req) => {
      const a = getAsset(req.params.id);
      if (!a.has_thumb) throw new HttpError(404, "No thumbnail for this file.");
      return fileResponse(thumbPath(a.hash, "thumb"), "image/webp", true);
    }),
    "/api/assets/:id/preview": handle((req) => {
      const a = getAsset(req.params.id);
      if (!a.has_thumb) throw new HttpError(404, "No preview for this file.");
      return fileResponse(thumbPath(a.hash, "preview"), "image/webp", true);
    }),
    "/api/assets/:id/original": handle((req) => {
      const a = getAsset(req.params.id);
      const res = fileResponse(join(config.dataDir, a.original), a.mime, true);
      if (new URL(req.url).searchParams.has("download")) {
        res.headers.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
      }
      return res;
    }),

    "/api/albums": {
      GET: handle(() => json(listAlbums())),
      POST: handle(async (req) => {
        const { name, assetIds = [] } = await body<{ name?: string; assetIds?: string[] }>(req);
        if (!name?.trim()) throw new HttpError(400, "Give the album a name.");
        const id = crypto.randomUUID();
        db.transaction(() => {
          db.run("INSERT INTO albums VALUES (?, ?, ?)", [id, name.trim(), now()]);
          for (const a of assetIds) db.run("INSERT OR IGNORE INTO album_assets VALUES (?, ?, ?)", [id, a, now()]);
        })();
        return json({ id, name: name.trim() }, 201);
      }),
    },

    "/api/albums/:id": {
      GET: handle((req) => {
        const a = getAlbum(req.params.id);
        return json({ id: a.id, name: a.name, createdAt: a.created_at });
      }),
      PATCH: handle(async (req) => {
        const album = getAlbum(req.params.id);
        const { name } = await body<{ name?: string }>(req);
        if (!name?.trim()) throw new HttpError(400, "Give the album a name.");
        db.run("UPDATE albums SET name = ? WHERE id = ?", [name.trim(), album.id]);
        return json({ id: album.id, name: name.trim() });
      }),
      // Deleting an album never deletes the photos in it.
      DELETE: handle((req) => {
        db.run("DELETE FROM albums WHERE id = ?", [getAlbum(req.params.id).id]);
        return json({ deleted: true });
      }),
    },

    "/api/albums/:id/assets": {
      POST: handle(async (req) => {
        const album = getAlbum(req.params.id);
        const { assetIds } = await body<{ assetIds: string[] }>(req);
        db.transaction(() => {
          for (const a of assetIds ?? []) db.run("INSERT OR IGNORE INTO album_assets VALUES (?, ?, ?)", [album.id, a, now()]);
        })();
        return json({ added: assetIds?.length ?? 0 });
      }),
      DELETE: handle(async (req) => {
        const album = getAlbum(req.params.id);
        const { assetIds } = await body<{ assetIds: string[] }>(req);
        db.transaction(() => {
          for (const a of assetIds ?? []) db.run("DELETE FROM album_assets WHERE album_id = ? AND asset_id = ?", [album.id, a]);
        })();
        return json({ removed: assetIds?.length ?? 0 });
      }),
    },
  },
  fetch: () => json({ error: "Not found." }, 404),
});

console.log(`shoebox api listening on :${server.port}, data in ${config.dataDir}`);
