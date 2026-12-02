export type Asset = {
  id: string;
  kind: "image" | "video";
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  takenAt: string;
  uploadedAt: string;
  camera: string | null;
  lens: string | null;
  exposure: string | null;
  latitude: number | null;
  longitude: number | null;
  hasThumb: boolean;
  favorite: boolean;
  deletedAt: string | null;
};

export type Album = { id: string; name: string; createdAt: string; count: number; coverId: string | null };
export type Stats = { assets: number; videos: number; bytes: number; trashed: number };
export type View = "all" | "favorites" | "trash";
export type UploadStatus = "created" | "duplicate" | "restored";
export type User = { id: string; username: string };

/** Fired when the server says the session is gone, so the app can show the sign-in screen. */
export const SIGNED_OUT = "shoebox:signed-out";
const signedOut = () => window.dispatchEvent(new Event(SIGNED_OUT));

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/api/auth/")) signedOut();
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}).`);
  return data as T;
}

const send = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });

export const api = {
  authState: () => req<{ setupRequired: boolean; user: User | null }>("/api/auth/state"),
  setup: (username: string, password: string) => req<{ user: User }>("/api/auth/setup", send("POST", { username, password })),
  login: (username: string, password: string) => req<{ user: User }>("/api/auth/login", send("POST", { username, password })),
  logout: () => req("/api/auth/logout", { method: "POST" }),
  changePassword: (current: string, next: string) => req("/api/auth/password", send("POST", { current, next })),

  stats: () => req<Stats>("/api/stats"),
  assets: (opts: { view?: View; album?: string; cursor?: string | null }) => {
    const q = new URLSearchParams();
    if (opts.view) q.set("view", opts.view);
    if (opts.album) q.set("album", opts.album);
    if (opts.cursor) q.set("cursor", opts.cursor);
    return req<{ assets: Asset[]; nextCursor: string | null }>(`/api/assets?${q}`);
  },
  update: (id: string, patch: { favorite?: boolean; deleted?: boolean }) => req<Asset>(`/api/assets/${id}`, send("PATCH", patch)),
  batch: (ids: string[], patch: { favorite?: boolean; deleted?: boolean }) => req("/api/assets/batch", send("POST", { ids, ...patch })),
  albums: () => req<Album[]>("/api/albums"),
  album: (id: string) => req<{ id: string; name: string }>(`/api/albums/${id}`),
  createAlbum: (name: string, assetIds: string[] = []) => req<{ id: string; name: string }>("/api/albums", send("POST", { name, assetIds })),
  renameAlbum: (id: string, name: string) => req(`/api/albums/${id}`, send("PATCH", { name })),
  deleteAlbum: (id: string) => req(`/api/albums/${id}`, { method: "DELETE" }),
  addToAlbum: (id: string, assetIds: string[]) => req(`/api/albums/${id}/assets`, send("POST", { assetIds })),
  removeFromAlbum: (id: string, assetIds: string[]) => req(`/api/albums/${id}/assets`, send("DELETE", { assetIds })),

  /**
   * Sends the file itself as the body (no multipart) so the server can stream it to disk.
   * XHR instead of fetch so the upload panel can show real progress.
   */
  upload: (file: File, onProgress: (fraction: number) => void) =>
    new Promise<{ status: UploadStatus; asset: Asset }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/assets");
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
      xhr.setRequestHeader("X-Last-Modified", String(file.lastModified));
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () => {
        let data: any = {};
        try { data = JSON.parse(xhr.responseText); } catch {}
        if (xhr.status === 401) signedOut();
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data.error ?? `Upload failed (${xhr.status}).`));
      };
      xhr.onerror = () => reject(new Error("The connection dropped during upload."));
      xhr.send(file);
    }),
};

export const thumbUrl = (id: string) => `/api/assets/${id}/thumb`;
export const previewUrl = (id: string) => `/api/assets/${id}/preview`;
export const originalUrl = (id: string, download = false) => `/api/assets/${id}/original${download ? "?download" : ""}`;

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

export function formatDuration(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}
