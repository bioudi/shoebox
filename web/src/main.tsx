import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, formatBytes, SIGNED_OUT, type Album, type Asset, type Stats, type User, type View } from "./api";
import { PasswordDialog, SignIn } from "./auth";
import { AlbumPicker, AlbumsIndex, Timeline, UploadPanel, Viewer, type UploadItem } from "./components";

type Route =
  | { name: "photos" }
  | { name: "favorites" }
  | { name: "trash" }
  | { name: "albums" }
  | { name: "album"; id: string };

function parseRoute(hash: string): Route {
  const [, a, b] = hash.replace(/^#/, "").split("/");
  if (a === "favorites") return { name: "favorites" };
  if (a === "trash") return { name: "trash" };
  if (a === "albums" && b) return { name: "album", id: b };
  if (a === "albums") return { name: "albums" };
  return { name: "photos" };
}

function useRoute() {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

/** Paged asset list for the current view, with infinite scroll. */
function useAssets(view: View | null, album: string | null, reloadKey: number) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "error">("loading");
  const [error, setError] = useState("");
  const token = useRef(0);

  useEffect(() => {
    if (!view && !album) return;
    const t = ++token.current;
    setState("loading");
    api.assets({ view: view ?? undefined, album: album ?? undefined })
      .then((r) => {
        if (t !== token.current) return;
        setAssets(r.assets);
        setCursor(r.nextCursor);
        setState("idle");
      })
      .catch((e) => { if (t === token.current) { setError(e.message); setState("error"); } });
  }, [view, album, reloadKey]);

  const loadMore = useCallback(() => {
    if (!cursor || state !== "idle") return;
    const t = token.current;
    setState("loading");
    api.assets({ view: view ?? undefined, album: album ?? undefined, cursor })
      .then((r) => {
        if (t !== token.current) return;
        setAssets((prev) => [...prev, ...r.assets]);
        setCursor(r.nextCursor);
        setState("idle");
      })
      .catch((e) => { setError(e.message); setState("error"); });
  }, [cursor, state, view, album]);

  return { assets, setAssets, loadMore, hasMore: !!cursor, state, error };
}

function App({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const route = useRoute();
  const [passwordDialog, setPasswordDialog] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey((k) => k + 1);
  const [stats, setStats] = useState<Stats | null>(null);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [albumName, setAlbumName] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewing, setViewing] = useState<number | null>(null);
  const [picker, setPicker] = useState(false);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const view: View | null =
    route.name === "photos" ? "all" : route.name === "favorites" ? "favorites" : route.name === "trash" ? "trash" : null;
  const albumId = route.name === "album" ? route.id : null;
  const { assets, setAssets, loadMore, hasMore, state, error } = useAssets(view, albumId, reloadKey);

  const refreshMeta = useCallback(() => {
    api.stats().then(setStats).catch(() => {});
    api.albums().then(setAlbums).catch(() => {});
  }, []);
  useEffect(refreshMeta, [refreshMeta, reloadKey]);

  useEffect(() => {
    setSelected(new Set());
    setViewing(null);
    if (albumId) api.album(albumId).then((a) => setAlbumName(a.name)).catch(() => setAlbumName(""));
  }, [route.name, albumId]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // ---- uploads ----------------------------------------------------------
  const queueFiles = useCallback((files: File[]) => {
    const items = files.map((file) => ({ key: crypto.randomUUID(), file, progress: 0, status: "waiting" as const }));
    if (items.length) setUploads((u) => [...u.filter((x) => x.status === "waiting" || x.status === "uploading"), ...items]);
  }, []);

  const albumForUploads = useRef<string | null>(null);
  albumForUploads.current = albumId;

  useEffect(() => {
    const active = uploads.filter((u) => u.status === "uploading").length;
    const next = uploads.filter((u) => u.status === "waiting").slice(0, Math.max(0, 3 - active));
    if (next.length === 0) {
      if (active === 0 && uploads.length && uploads.every((u) => u.status !== "waiting")) {
        const created = uploads.filter((u) => u.status === "created" || u.status === "restored").length;
        if (created) reload();
      }
      return;
    }
    const patch = (key: string, p: Partial<UploadItem>) => setUploads((list) => list.map((x) => (x.key === key ? { ...x, ...p } : x)));
    for (const item of next) {
      patch(item.key, { status: "uploading" });
      api.upload(item.file, (progress) => patch(item.key, { progress }))
        .then(async (r) => {
          if (albumForUploads.current) await api.addToAlbum(albumForUploads.current, [r.asset.id]).catch(() => {});
          patch(item.key, { status: r.status, progress: 1 });
        })
        .catch((e) => patch(item.key, { status: "failed", error: e.message }));
    }
  }, [uploads]);

  // Drop files anywhere on the page.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setDragging(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      queueFiles([...(e.dataTransfer?.files ?? [])]);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, [queueFiles]);

  // ---- actions ----------------------------------------------------------
  const ids = [...selected];
  const inTrash = route.name === "trash";

  const removeLocally = (gone: string[]) => {
    const set = new Set(gone);
    setAssets((list) => list.filter((a) => !set.has(a.id)));
    setSelected(new Set());
  };

  const act = async (fn: () => Promise<unknown>, done: string, after?: () => void) => {
    try {
      await fn();
      after?.();
      setToast(done);
      refreshMeta();
    } catch (e: any) {
      setToast(e.message);
    }
  };

  const favoriteSelected = () => {
    const value = !assets.filter((a) => selected.has(a.id)).every((a) => a.favorite);
    act(() => api.batch(ids, { favorite: value }), value ? `Added ${ids.length} to favorites` : `Removed ${ids.length} from favorites`, () => {
      if (route.name === "favorites" && !value) removeLocally(ids);
      else setAssets((list) => list.map((a) => (selected.has(a.id) ? { ...a, favorite: value } : a)));
      setSelected(new Set());
    });
  };
  const trashSelected = () =>
    act(() => api.batch(ids, { deleted: true }), `Moved ${ids.length} to trash`, () => removeLocally(ids));
  const restoreSelected = () =>
    act(() => api.batch(ids, { deleted: false }), `Restored ${ids.length}`, () => removeLocally(ids));
  const removeFromAlbum = () =>
    act(() => api.removeFromAlbum(albumId!, ids), `Removed ${ids.length} from this album`, () => removeLocally(ids));

  const updateAsset = (a: Asset) => setAssets((list) => list.map((x) => (x.id === a.id ? a : x)));

  const title =
    route.name === "photos" ? "Photos"
    : route.name === "favorites" ? "Favorites"
    : route.name === "trash" ? "Trash"
    : route.name === "albums" ? "Albums"
    : albumName || "Album";

  const nav: [Route["name"], string, string][] = [
    ["photos", "#/", "Photos"],
    ["favorites", "#/favorites", "Favorites"],
    ["albums", "#/albums", "Albums"],
    ["trash", "#/trash", "Trash"],
  ];

  const selectedFavorite = useMemo(
    () => ids.length > 0 && assets.filter((a) => selected.has(a.id)).every((a) => a.favorite),
    [selected, assets],
  );

  return (
    <div className="shell">
      <aside className="sidebar">
        <a className="brand" href="#/" aria-label="Shoebox home">
          <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
            <rect x="3" y="11" width="26" height="17" rx="2" fill="currentColor" />
            <rect x="5" y="5" width="22" height="7" rx="1.5" fill="var(--marker)" />
          </svg>
          Shoebox
        </a>
        <nav>
          {nav.map(([name, href, label]) => (
            <a key={name} href={href} aria-current={route.name === name || (name === "albums" && route.name === "album") ? "page" : undefined}>
              {label}
              {name === "trash" && stats?.trashed ? <span className="count">{stats.trashed}</span> : null}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          {stats && (
            <p className="usage">
              {stats.assets.toLocaleString()} {stats.assets === 1 ? "item" : "items"}, {formatBytes(stats.bytes)}
            </p>
          )}
          <div className="account">
            <span className="account-name" title="Signed in">{user.username}</span>
            <button className="ghost" onClick={() => setPasswordDialog(true)}>Change password</button>
            <button className="ghost" onClick={onSignOut}>Sign out</button>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className={`topbar${selected.size ? " selecting" : ""}`}>
          {selected.size ? (
            <>
              <button className="ghost" onClick={() => setSelected(new Set())} aria-label="Clear selection">✕</button>
              <h1 className="sel-count">{selected.size} selected</h1>
              <div className="actions">
                {inTrash ? (
                  <button onClick={restoreSelected}>Restore</button>
                ) : (
                  <>
                    <button onClick={favoriteSelected}>{selectedFavorite ? "Unfavorite" : "Favorite"}</button>
                    <button onClick={() => setPicker(true)}>Add to album</button>
                    {albumId && <button onClick={removeFromAlbum}>Remove from album</button>}
                    <button className="danger" onClick={trashSelected}>Move to trash</button>
                  </>
                )}
              </div>
            </>
          ) : (
            <>
              <h1>{title}</h1>
              <div className="actions">
                {route.name === "album" && (
                  <>
                    <button className="ghost" onClick={() => {
                      const name = prompt("Rename album", albumName)?.trim();
                      if (name) act(() => api.renameAlbum(albumId!, name), "Album renamed", () => setAlbumName(name));
                    }}>Rename</button>
                    <button className="ghost" onClick={() => {
                      if (confirm(`Delete the album “${albumName}”? The photos stay in your library.`))
                        act(() => api.deleteAlbum(albumId!), "Album deleted", () => (location.hash = "#/albums"));
                    }}>Delete album</button>
                  </>
                )}
                {route.name === "albums" && (
                  <button className="ghost" onClick={() => {
                    const name = prompt("Album name")?.trim();
                    if (name) act(() => api.createAlbum(name), "Album created");
                  }}>New album</button>
                )}
                {!inTrash && <button className="primary" onClick={() => fileInput.current?.click()}>Upload</button>}
              </div>
            </>
          )}
        </header>

        {route.name === "albums" ? (
          <AlbumsIndex albums={albums} />
        ) : (
          <Timeline
            assets={assets}
            selected={selected}
            setSelected={setSelected}
            onOpen={setViewing}
            loadMore={loadMore}
            hasMore={hasMore}
            loading={state === "loading"}
            error={state === "error" ? error : null}
            empty={
              route.name === "photos" ? (
                <>
                  <h2>Nothing here yet</h2>
                  <p>Drop photos and videos anywhere on this page. Shoebox keeps the originals untouched and skips files you've already uploaded.</p>
                  <button className="primary" onClick={() => fileInput.current?.click()}>Choose files</button>
                </>
              ) : route.name === "favorites" ? (
                <>
                  <h2>No favorites yet</h2>
                  <p>Open a photo and press F, or select a few and choose Favorite.</p>
                </>
              ) : route.name === "trash" ? (
                <>
                  <h2>Trash is empty</h2>
                  <p>Photos you move to trash wait here until you restore them.</p>
                </>
              ) : (
                <>
                  <h2>This album is empty</h2>
                  <p>Upload while this album is open, or select photos in your library and choose Add to album.</p>
                </>
              )
            }
          />
        )}
      </main>

      <input
        ref={fileInput}
        type="file"
        multiple
        accept="image/*,video/*,.heic,.heif,.dng"
        hidden
        onChange={(e) => { queueFiles([...(e.target.files ?? [])]); e.target.value = ""; }}
      />

      {viewing !== null && assets[viewing] && (
        <Viewer
          assets={assets}
          index={viewing}
          onIndex={setViewing}
          onClose={() => setViewing(null)}
          inTrash={inTrash}
          onChange={(a, gone) => {
            if (gone) {
              setAssets((list) => list.filter((x) => x.id !== a.id));
              if (viewing >= assets.length - 1) setViewing(assets.length > 1 ? viewing - 1 : null);
              refreshMeta();
            } else updateAsset(a);
          }}
          onToast={setToast}
        />
      )}

      {picker && (
        <AlbumPicker
          albums={albums}
          onClose={() => setPicker(false)}
          onPick={(album) => {
            setPicker(false);
            act(() => api.addToAlbum(album.id, ids), `Added ${ids.length} to ${album.name}`, () => setSelected(new Set()));
          }}
          onCreate={(name) => {
            setPicker(false);
            act(() => api.createAlbum(name, ids), `Created ${name} with ${ids.length} ${ids.length === 1 ? "item" : "items"}`, () => setSelected(new Set()));
          }}
        />
      )}

      {dragging && (
        <div className="dropzone" aria-hidden="true">
          <p>Drop to upload{albumId && albumName ? ` to ${albumName}` : ""}</p>
        </div>
      )}

      <UploadPanel items={uploads} onDismiss={() => setUploads((u) => u.filter((x) => x.status === "waiting" || x.status === "uploading"))} />

      {passwordDialog && <PasswordDialog onClose={() => setPasswordDialog(false)} onToast={setToast} />}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

/** Shows first-run setup, sign-in, or the library, and drops back to sign-in if the session ends. */
function Root() {
  const [state, setState] = useState<{ setupRequired: boolean; user: User | null } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api.authState().then(setState).catch((e) => setError(e.message));
    const out = () => setState({ setupRequired: false, user: null });
    addEventListener(SIGNED_OUT, out);
    return () => removeEventListener(SIGNED_OUT, out);
  }, []);

  if (error) return <div className="empty"><h2>Shoebox isn't reachable</h2><p>{error}</p></div>;
  if (!state) return null;
  if (!state.user) {
    return <SignIn setup={state.setupRequired} onDone={(user) => setState({ setupRequired: false, user })} />;
  }
  return (
    <App
      key={state.user.id}
      user={state.user}
      onSignOut={() => api.logout().finally(() => setState({ setupRequired: false, user: null }))}
    />
  );
}

createRoot(document.getElementById("root")!).render(<Root />);
