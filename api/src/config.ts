import { resolve } from "node:path";

export const config = {
  port: Number(process.env.PORT ?? 3001),
  /** Holds the SQLite database, originals and generated thumbnails. Mount a volume here. */
  dataDir: resolve(process.env.DATA_DIR ?? "./data"),
  /** Largest single upload, in bytes. */
  maxUpload: Number(process.env.MAX_UPLOAD_BYTES ?? 8 * 1024 ** 3),
  thumbSize: 480,
  previewSize: 2048,
};
