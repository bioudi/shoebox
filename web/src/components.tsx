import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  api, formatBytes, formatDuration, originalUrl, previewUrl, thumbUrl,
  type Album, type Asset, type UploadStatus,
} from "./api";

const monthFmt = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });

const ratio = (a: Asset) => (a.width && a.height ? Math.min(3, Math.max(0.5, a.width / a.height)) : 1);

type Group = { key: string; label: string; days: { key: string; label: string; items: { asset: Asset; index: number }[] }[] };

function groupByMonth(assets: Asset[]): Group[] {
  const groups: Group[] = [];
  assets.forEach((asset, index) => {
    const d = new Date(asset.takenAt);
    const mKey = `${d.getFullYear()}-${d.getMonth()}`;
    const dKey = `${mKey}-${d.getDate()}`;
    let g = groups.at(-1);
    if (!g || g.key !== mKey) groups.push((g = { key: mKey, label: monthFmt.format(d), days: [] }));
    let day = g.days.at(-1);
    if (!day || day.key !== dKey) g.days.push((day = { key: dKey, label: dayFmt.format(d), items: [] }));
    day.items.push({ asset, index });
  });
  return groups;
}

// ---- Timeline -------------------------------------------------------------

export function Timeline(props: {
  assets: Asset[];
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  onOpen: (index: number) => void;
  loadMore: () => void;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  empty: ReactNode;
}) {
  const { assets, selected, setSelected, onOpen, loadMore, hasMore, loading, error, empty } = props;
  const groups = useMemo(() => groupByMonth(assets), [assets]);
  const sentinel = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | null>(null);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && loadMore(), { rootMargin: "1200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loadMore]);

  const toggle = (index: number, range: boolean) => {
    const next = new Set(selected);
    const id = assets[index]!.id;
    if (range && anchor.current !== null) {
      const [lo, hi] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
      for (let i = lo; i <= hi; i++) next.add(assets[i]!.id);
    } else if (next.has(id)) next.delete(id);
    else next.add(id);
    anchor.current = index;
    setSelected(next);
  };

  const selectDay = (items: { asset: Asset }[]) => {
    const next = new Set(selected);
    const all = items.every((i) => next.has(i.asset.id));
    for (const i of items) all ? next.delete(i.asset.id) : next.add(i.asset.id);
    setSelected(next);
  };

  if (error) return <div className="empty"><h2>Couldn't load your photos</h2><p>{error}</p></div>;
  if (!loading && assets.length === 0) return <div className="empty">{empty}</div>;

  const selecting = selected.size > 0;

  return (
    <div className={`timeline${selecting ? " selecting" : ""}`}>
      {groups.map((g) => (
        <section key={g.key} className="month">
          <h2 className="month-label">{g.label}</h2>
          {g.days.map((day) => (
            <div key={day.key} className="day">
              <button className="day-label" onClick={() => selectDay(day.items)} title="Select this day">
                {day.label}
              </button>
              <div className="sheet">
                {day.items.map(({ asset, index }) => {
                  const r = ratio(asset);
                  const isSel = selected.has(asset.id);
                  return (
                    <div
                      key={asset.id}
                      className={`frame${isSel ? " selected" : ""}`}
                      style={{ flexGrow: r, "--r": r } as CSSProperties}
                    >
                      <i style={{ paddingBottom: `${100 / r}%` }} />
                      <button
                        className="open"
                        aria-label={`${asset.kind === "video" ? "Video" : "Photo"}, ${fullFmt.format(new Date(asset.takenAt))}`}
                        onClick={(e) => (selecting || e.shiftKey || e.metaKey || e.ctrlKey ? toggle(index, e.shiftKey) : onOpen(index))}
                      >
                        {asset.hasThumb
                          ? <img src={thumbUrl(asset.id)} alt="" loading="lazy" decoding="async" draggable={false} />
                          : <span className="nothumb">{asset.filename}</span>}
                      </button>
                      <button
                        className="check"
                        role="checkbox"
                        aria-checked={isSel}
                        aria-label="Select"
                        onClick={(e) => toggle(index, e.shiftKey)}
                      />
                      {asset.kind === "video" && (
                        <span className="badge">{asset.duration ? formatDuration(asset.duration) : "Video"}</span>
                      )}
                      {asset.favorite && <span className="fav" aria-label="Favorite">♥</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      ))}
      <div ref={sentinel} className="sentinel">{loading && <span className="loading">Loading</span>}</div>
    </div>
  );
}

// ---- Viewer ---------------------------------------------------------------

export function Viewer(props: {
  assets: Asset[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onChange: (a: Asset, gone?: boolean) => void;
  onToast: (msg: string) => void;
  inTrash: boolean;
}) {
  const { assets, index, onIndex, onClose, onChange, onToast, inTrash } = props;
  const asset = assets[index]!;
  const [info, setInfo] = useState(() => localStorage.getItem("shoebox.info") === "1");
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => localStorage.setItem("shoebox.info", info ? "1" : "0"), [info]);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; prev?.focus(); };
  }, []);

  const favorite = async () => {
    try { onChange(await api.update(asset.id, { favorite: !asset.favorite })); }
    catch (e: any) { onToast(e.message); }
  };
  const trash = async () => {
    try {
      await api.update(asset.id, { deleted: !inTrash });
      onChange(asset, true);
      onToast(inTrash ? "Restored" : "Moved to trash");
    } catch (e: any) { onToast(e.message); }
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" && index < assets.length - 1) onIndex(index + 1);
      else if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      else if (e.key.toLowerCase() === "f" && !inTrash) favorite();
      else if (e.key.toLowerCase() === "i") setInfo((v) => !v);
      else if ((e.key === "Delete" || e.key === "Backspace") && !inTrash) trash();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  // Warm the cache for the neighbours so arrowing feels instant.
  useEffect(() => {
    for (const n of [assets[index + 1], assets[index - 1]]) if (n?.hasThumb && n.kind === "image") new Image().src = previewUrl(n.id);
  }, [index, assets]);

  const exposure = asset.exposure ? (JSON.parse(asset.exposure) as Record<string, string | number | undefined>) : null;
  const facts: [string, ReactNode][] = [
    ["Taken", fullFmt.format(new Date(asset.takenAt))],
    ["File", asset.filename],
    ["Size", `${asset.width && asset.height ? `${asset.width} × ${asset.height}, ` : ""}${formatBytes(asset.size)}`],
  ];
  if (asset.duration) facts.push(["Length", formatDuration(asset.duration)]);
  if (asset.camera) facts.push(["Camera", asset.camera]);
  if (asset.lens) facts.push(["Lens", asset.lens]);
  if (exposure) {
    const parts = [
      exposure.shutter,
      exposure.aperture && `f/${exposure.aperture}`,
      exposure.iso && `ISO ${exposure.iso}`,
      exposure.focalLength && `${Math.round(Number(exposure.focalLength))} mm`,
    ].filter(Boolean);
    if (parts.length) facts.push(["Exposure", parts.join(", ")]);
  }
  if (asset.latitude != null && asset.longitude != null) {
    facts.push([
      "Location",
      <a href={`https://www.openstreetmap.org/?mlat=${asset.latitude}&mlon=${asset.longitude}#map=15/${asset.latitude}/${asset.longitude}`} target="_blank" rel="noreferrer noopener">
        {asset.latitude.toFixed(5)}, {asset.longitude.toFixed(5)}
      </a>,
    ]);
  }
  facts.push(["Uploaded", fullFmt.format(new Date(asset.uploadedAt))]);

  return (
    <div className={`viewer${info ? " with-info" : ""}`} role="dialog" aria-modal="true" aria-label={asset.filename}>
      <div className="viewer-bar">
        <button ref={closeRef} onClick={onClose} aria-label="Close (Esc)">✕</button>
        <span className="viewer-date">{fullFmt.format(new Date(asset.takenAt))}</span>
        <div className="actions">
          {!inTrash && (
            <button onClick={favorite} aria-pressed={asset.favorite} title="Favorite (F)">
              {asset.favorite ? "♥ Favorited" : "♡ Favorite"}
            </button>
          )}
          <button onClick={() => setInfo((v) => !v)} aria-pressed={info} title="Info (I)">Info</button>
          <a className="btn" href={originalUrl(asset.id, true)}>Download</a>
          <button onClick={trash} title={inTrash ? "Restore" : "Move to trash (Delete)"}>{inTrash ? "Restore" : "Trash"}</button>
        </div>
      </div>

      <div className="stage" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {asset.kind === "video" ? (
          <video key={asset.id} src={originalUrl(asset.id)} poster={asset.hasThumb ? previewUrl(asset.id) : undefined} controls autoPlay playsInline />
        ) : asset.hasThumb ? (
          <img key={asset.id} src={previewUrl(asset.id)} alt={asset.filename} />
        ) : (
          <p className="nopreview">No preview for {asset.filename}. Download it to open the original.</p>
        )}
        {index > 0 && <button className="nav prev" onClick={() => onIndex(index - 1)} aria-label="Previous">‹</button>}
        {index < assets.length - 1 && <button className="nav next" onClick={() => onIndex(index + 1)} aria-label="Next">›</button>}
      </div>

      {info && (
        <aside className="info">
          <dl>
            {facts.map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
            ))}
          </dl>
        </aside>
      )}
    </div>
  );
}

// ---- Albums ---------------------------------------------------------------

export function AlbumsIndex({ albums }: { albums: Album[] }) {
  if (albums.length === 0)
    return (
      <div className="empty">
        <h2>No albums yet</h2>
        <p>Select photos in your library and choose Add to album, or use New album above.</p>
      </div>
    );
  return (
    <ul className="albums">
      {albums.map((a) => (
        <li key={a.id}>
          <a href={`#/albums/${a.id}`}>
            <span className="cover">{a.coverId && <img src={thumbUrl(a.coverId)} alt="" loading="lazy" />}</span>
            <strong>{a.name}</strong>
            <span className="meta">{a.count} {a.count === 1 ? "item" : "items"}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export function AlbumPicker(props: {
  albums: Album[];
  onPick: (a: Album) => void;
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="picker-title">
        <h2 id="picker-title">Add to album</h2>
        <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) props.onCreate(name.trim()); }}>
          <input ref={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="New album name" />
          <button className="primary" disabled={!name.trim()}>Create</button>
        </form>
        {props.albums.length > 0 && (
          <ul>
            {props.albums.map((a) => (
              <li key={a.id}>
                <button onClick={() => props.onPick(a)}>
                  <span className="cover">{a.coverId && <img src={thumbUrl(a.coverId)} alt="" />}</span>
                  <span>{a.name}</span>
                  <span className="meta">{a.count}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---- Uploads --------------------------------------------------------------

export type UploadItem = {
  key: string;
  file: File;
  progress: number;
  status: "waiting" | "uploading" | "failed" | UploadStatus;
  error?: string;
};

export function UploadPanel({ items, onDismiss }: { items: UploadItem[]; onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  const count = (s: UploadItem["status"]) => items.filter((i) => i.status === s).length;
  const done = items.filter((i) => i.status !== "waiting" && i.status !== "uploading").length;
  const busy = done < items.length;
  const totalBytes = items.reduce((s, i) => s + i.file.size, 0);
  const sentBytes = items.reduce((s, i) => s + i.file.size * (i.status === "waiting" ? 0 : i.progress), 0);
  const failed = count("failed");
  const dupes = count("duplicate");

  const summary = busy
    ? `Uploading ${done + 1 > items.length ? items.length : done + 1} of ${items.length}`
    : [
        `${count("created") + count("restored")} uploaded`,
        dupes ? `${dupes} already in your library` : "",
        failed ? `${failed} failed` : "",
      ].filter(Boolean).join(", ");

  return (
    <div className="uploads" role="status">
      <div className="uploads-head">
        <button className="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{summary}</button>
        {!busy && <button className="ghost" onClick={onDismiss} aria-label="Dismiss">✕</button>}
      </div>
      <div className="bar"><span style={{ width: `${totalBytes ? (sentBytes / totalBytes) * 100 : 100}%` }} /></div>
      {(open || failed > 0) && (
        <ul>
          {items.filter((i) => open || i.status === "failed").map((i) => (
            <li key={i.key} className={i.status}>
              <span className="name">{i.file.name}</span>
              <span className="state">
                {i.status === "uploading" ? `${Math.round(i.progress * 100)}%`
                  : i.status === "failed" ? i.error
                  : i.status === "duplicate" ? "Already uploaded"
                  : i.status === "waiting" ? "Waiting"
                  : "Done"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
