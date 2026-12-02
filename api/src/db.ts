import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config";

mkdirSync(config.dataDir, { recursive: true });

export const db = new Database(join(config.dataDir, "shoebox.db"), { create: true, strict: true });

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS assets (
    id           TEXT PRIMARY KEY,
    hash         TEXT NOT NULL UNIQUE,
    kind         TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    filename     TEXT NOT NULL,
    mime         TEXT NOT NULL,
    size         INTEGER NOT NULL,
    width        INTEGER,
    height       INTEGER,
    duration     REAL,
    taken_at     TEXT NOT NULL,
    uploaded_at  TEXT NOT NULL,
    camera       TEXT,
    lens         TEXT,
    exposure     TEXT,
    latitude     REAL,
    longitude    REAL,
    original     TEXT NOT NULL,
    has_thumb    INTEGER NOT NULL DEFAULT 0,
    favorite     INTEGER NOT NULL DEFAULT 0,
    deleted_at   TEXT
  );
  CREATE INDEX IF NOT EXISTS assets_timeline ON assets (deleted_at, taken_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS albums (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS album_assets (
    album_id  TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    asset_id  TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    added_at  TEXT NOT NULL,
    PRIMARY KEY (album_id, asset_id)
  );
`);

export type AssetRow = {
  id: string;
  hash: string;
  kind: "image" | "video";
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  taken_at: string;
  uploaded_at: string;
  camera: string | null;
  lens: string | null;
  exposure: string | null;
  latitude: number | null;
  longitude: number | null;
  original: string;
  has_thumb: number;
  favorite: number;
  deleted_at: string | null;
};

/** Shape sent to the browser. Storage paths stay on the server. */
export function toApi(a: AssetRow) {
  return {
    id: a.id,
    kind: a.kind,
    filename: a.filename,
    mime: a.mime,
    size: a.size,
    width: a.width,
    height: a.height,
    duration: a.duration,
    takenAt: a.taken_at,
    uploadedAt: a.uploaded_at,
    camera: a.camera,
    lens: a.lens,
    exposure: a.exposure,
    latitude: a.latitude,
    longitude: a.longitude,
    hasThumb: !!a.has_thumb,
    favorite: !!a.favorite,
    deletedAt: a.deleted_at,
  };
}
