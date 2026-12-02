import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import exifr from "exifr";
import sharp from "sharp";
import { config } from "./config";
import { db, type AssetRow } from "./db";

const hasFfmpeg = !!Bun.which("ffmpeg");
const hasFfprobe = !!Bun.which("ffprobe");
const hasHeifConvert = !!Bun.which("heif-convert");

const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif", ".tif", ".tiff", ".heic", ".heif", ".dng"]);
const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp"]);

export function kindOf(name: string, mime: string): "image" | "video" | null {
  const ext = extname(name).toLowerCase();
  if (mime.startsWith("image/") || IMAGE_EXT.has(ext)) return "image";
  if (mime.startsWith("video/") || VIDEO_EXT.has(ext)) return "video";
  return null;
}

export function thumbPath(hash: string, variant: "thumb" | "preview") {
  return join(config.dataDir, "thumbs", hash.slice(0, 2), `${hash}-${variant}.webp`);
}

export type IngestResult = { status: "created" | "duplicate" | "restored"; asset: AssetRow };

export type Upload = {
  body: ReadableStream<Uint8Array>;
  filename: string;
  mime: string;
  /** The file's modified time from the browser, used when a file has no capture date. */
  lastModified?: number;
};

const TMP_DIR = () => join(config.dataDir, "tmp");
const FLUSH_EVERY = 8 * 1024 * 1024;

/** Remove half-written uploads left behind by a crash or restart. */
export async function cleanTmp() {
  await rm(TMP_DIR(), { recursive: true, force: true });
  await mkdir(TMP_DIR(), { recursive: true });
}

/**
 * Write the request body to a temp file, hashing it on the way. Memory use stays at a few MB
 * whatever the file size: nothing holds the whole file.
 */
async function receive(body: ReadableStream<Uint8Array>, tmp: string) {
  const hasher = new Bun.CryptoHasher("sha256");
  const sink = Bun.file(tmp).writer({ highWaterMark: 1024 * 1024 });
  const reader = body.getReader();
  let size = 0;
  let unflushed = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > config.maxUpload) {
        throw new HttpError(413, `This file is larger than the ${Math.round(config.maxUpload / 1024 ** 3)} GB upload limit.`);
      }
      hasher.update(value);
      sink.write(value);
      unflushed += value.byteLength;
      // Flush regularly so a fast network can't pile data up in memory ahead of the disk.
      if (unflushed >= FLUSH_EVERY) {
        await sink.flush();
        unflushed = 0;
      }
    }
    await sink.end();
  } catch (err) {
    reader.cancel().catch(() => {});
    await Promise.resolve(sink.end()).catch(() => {});
    throw err instanceof HttpError ? err : new HttpError(400, "The upload stopped before the whole file arrived.");
  }
  if (size === 0) throw new HttpError(400, "The uploaded file is empty.");
  return { hash: hasher.digest("hex"), size };
}

/**
 * Store one uploaded file. Originals are never modified: they are written once under
 * originals/YYYY/MM/<sha256>.<ext>, and everything else (thumbnails, metadata) is derived.
 */
export async function ingest(upload: Upload): Promise<IngestResult> {
  const { filename, mime, lastModified } = upload;
  const kind = kindOf(filename, mime);
  if (!kind) throw new HttpError(415, `${filename} isn't a photo or video Shoebox can store.`);

  const ext = extname(filename).toLowerCase() || (kind === "image" ? ".jpg" : ".mp4");
  await mkdir(TMP_DIR(), { recursive: true });
  const tmp = join(TMP_DIR(), `${crypto.randomUUID()}${ext}`);

  try {
    const { hash, size } = await receive(upload.body, tmp);

    const existing = db.query<AssetRow, [string]>("SELECT * FROM assets WHERE hash = ?").get(hash);
    if (existing) {
      if (existing.deleted_at) {
        db.run("UPDATE assets SET deleted_at = NULL WHERE id = ?", [existing.id]);
        return { status: "restored", asset: { ...existing, deleted_at: null } };
      }
      return { status: "duplicate", asset: existing };
    }

    const meta = kind === "image" ? await imageMeta(tmp) : await videoMeta(tmp);
    // ISO 8601. Either an instant ("...Z") or, for EXIF without a zone, a floating wall time.
    const takenAt = meta.takenAt ?? new Date(lastModified && lastModified > 0 ? lastModified : Date.now()).toISOString();
    const relOriginal = join("originals", takenAt.slice(0, 4), takenAt.slice(5, 7), `${hash}${ext}`);
    const absOriginal = join(config.dataDir, relOriginal);
    await mkdir(dirname(absOriginal), { recursive: true });
    await rename(tmp, absOriginal);

    const hasThumb = await makeThumbnails(kind, hash, absOriginal);

    const row: AssetRow = {
      id: crypto.randomUUID(),
      hash,
      kind,
      filename,
      mime: mime || "application/octet-stream",
      size,
      width: meta.width ?? null,
      height: meta.height ?? null,
      duration: meta.duration ?? null,
      taken_at: takenAt,
      uploaded_at: new Date().toISOString(),
      camera: meta.camera ?? null,
      lens: meta.lens ?? null,
      exposure: meta.exposure ? JSON.stringify(meta.exposure) : null,
      latitude: meta.latitude ?? null,
      longitude: meta.longitude ?? null,
      original: relOriginal,
      has_thumb: hasThumb ? 1 : 0,
      favorite: 0,
      deleted_at: null,
    };
    db.query(
      `INSERT INTO assets VALUES ($id,$hash,$kind,$filename,$mime,$size,$width,$height,$duration,$taken_at,
        $uploaded_at,$camera,$lens,$exposure,$latitude,$longitude,$original,$has_thumb,$favorite,$deleted_at)`,
    ).run(row);
    return { status: "created", asset: row };
  } finally {
    await rm(tmp, { force: true });
  }
}

type Meta = {
  takenAt?: string;
  width?: number;
  height?: number;
  duration?: number;
  camera?: string;
  lens?: string;
  exposure?: { shutter?: string; aperture?: number; iso?: number; focalLength?: number };
  latitude?: number;
  longitude?: number;
};

async function imageMeta(path: string): Promise<Meta> {
  const meta: Meta = {};
  try {
    const exif = await exifr.parse(path, { gps: true, tiff: true, exif: true, reviveValues: true });
    if (exif) {
      const date = exif.DateTimeOriginal ?? exif.CreateDate ?? exif.ModifyDate;
      if (date instanceof Date && !isNaN(date.getTime())) {
        // EXIF dates are the camera's wall-clock time with no zone. exifr reads them in the
        // process zone (TZ=UTC in the container), so the ISO string holds the wall time.
        const wall = date.toISOString().slice(0, 19);
        const offset = exif.OffsetTimeOriginal ?? exif.OffsetTime;
        if (typeof offset === "string" && /^[+-]\d{2}:\d{2}$/.test(offset)) {
          meta.takenAt = new Date(wall + offset).toISOString();
        } else {
          // No zone recorded: store it without one so every viewer sees the time on the camera's clock.
          meta.takenAt = wall;
        }
      }
      const make = typeof exif.Make === "string" ? exif.Make.trim() : "";
      const model = typeof exif.Model === "string" ? exif.Model.trim() : "";
      meta.camera = (model.toLowerCase().startsWith(make.toLowerCase()) ? model : [make, model].filter(Boolean).join(" ")) || undefined;
      meta.lens = exif.LensModel || undefined;
      meta.exposure = {
        shutter: exif.ExposureTime ? formatShutter(exif.ExposureTime) : undefined,
        aperture: exif.FNumber,
        iso: exif.ISO,
        focalLength: exif.FocalLength,
      };
      if (Number.isFinite(exif.latitude) && Number.isFinite(exif.longitude)) {
        meta.latitude = exif.latitude;
        meta.longitude = exif.longitude;
      }
    }
  } catch {
    // Files without EXIF are normal (screenshots, edited exports).
  }
  try {
    const info = await sharp(path).metadata();
    const rotated = (info.orientation ?? 1) >= 5;
    meta.width = rotated ? info.height : info.width;
    meta.height = rotated ? info.width : info.height;
  } catch {
    // Formats sharp can't decode (e.g. HEIC on Linux) fall back to ffprobe.
    Object.assign(meta, await probe(path));
    delete meta.duration;
  }
  return meta;
}

async function videoMeta(path: string): Promise<Meta> {
  return probe(path);
}

async function probe(path: string): Promise<Meta> {
  if (!hasFfprobe) return {};
  const proc = Bun.spawn(
    ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", path],
    { stdout: "pipe", stderr: "ignore" },
  );
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  try {
    const json = JSON.parse(out);
    const stream = (json.streams ?? []).find((s: any) => s.codec_type === "video");
    const tags = { ...(json.format?.tags ?? {}), ...(stream?.tags ?? {}) };
    const rotation = Math.abs(
      Number(stream?.side_data_list?.find((d: any) => d.rotation !== undefined)?.rotation ?? tags.rotate ?? 0),
    );
    const swap = rotation === 90 || rotation === 270;
    const created = tags.creation_time ?? tags["com.apple.quicktime.creationdate"];
    const takenAt = created ? new Date(created) : undefined;
    const iso6709: string | undefined = tags["com.apple.quicktime.location.ISO6709"] ?? tags.location;
    const loc = iso6709?.match(/([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
    return {
      width: stream ? (swap ? stream.height : stream.width) : undefined,
      height: stream ? (swap ? stream.width : stream.height) : undefined,
      duration: json.format?.duration ? Number(json.format.duration) : undefined,
      takenAt: takenAt && !isNaN(takenAt.getTime()) ? takenAt.toISOString() : undefined,
      camera: tags["com.apple.quicktime.model"] || undefined,
      latitude: loc ? Number(loc[1]) : undefined,
      longitude: loc ? Number(loc[2]) : undefined,
    };
  } catch {
    return {};
  }
}

/** HEIC/HEIF (iPhone photos): sharp's prebuilt libvips can't decode HEVC, libheif can. */
async function heifToJpeg(path: string): Promise<Uint8Array | null> {
  if (!hasHeifConvert || !/\.hei[cf]$/i.test(path)) return null;
  const out = `${path}.jpg`;
  const proc = Bun.spawn(["heif-convert", "-q", "92", path, out], { stdout: "ignore", stderr: "ignore" });
  await proc.exited;
  const file = Bun.file(out);
  if (!(await file.exists())) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await rm(out, { force: true });
  return bytes;
}

/** Decode one frame with ffmpeg as PNG, for videos and image formats sharp can't read. */
async function ffmpegFrame(path: string, video: boolean): Promise<Uint8Array | null> {
  if (!video) {
    const heif = await heifToJpeg(path);
    if (heif) return heif;
  }
  if (!hasFfmpeg) return null;
  const args = ["ffmpeg", "-v", "error"];
  if (video) args.push("-ss", "1");
  args.push("-i", path, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-");
  let proc = Bun.spawn(args, { stdout: "pipe", stderr: "ignore" });
  let png = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
  await proc.exited;
  if (png.byteLength === 0 && video) {
    // Clips shorter than a second: take the first frame instead.
    proc = Bun.spawn(args.filter((a, i) => !(a === "-ss" || args[i - 1] === "-ss")), { stdout: "pipe", stderr: "ignore" });
    png = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
    await proc.exited;
  }
  return png.byteLength > 0 ? png : null;
}

async function makeThumbnails(kind: "image" | "video", hash: string, path: string) {
  // Images are read from disk by sharp; videos and undecodable images go through a decoded frame.
  let source: string | Uint8Array | null = kind === "image" ? path : await ffmpegFrame(path, true);
  for (let attempt = 0; attempt < 2 && source; attempt++) {
    try {
      const base = sharp(source, { failOn: "none" }).rotate();
      await mkdir(dirname(thumbPath(hash, "thumb")), { recursive: true });
      await base.clone().resize(config.thumbSize, config.thumbSize, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 78 }).toFile(thumbPath(hash, "thumb"));
      await base.clone().resize(config.previewSize, config.previewSize, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 85 }).toFile(thumbPath(hash, "preview"));
      return true;
    } catch {
      source = kind === "image" && attempt === 0 ? await ffmpegFrame(path, false) : null;
    }
  }
  return false;
}

function formatShutter(seconds: number) {
  if (seconds >= 1) return `${Math.round(seconds * 10) / 10}s`;
  return `1/${Math.round(1 / seconds)}s`;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
