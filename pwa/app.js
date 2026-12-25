// The hub app: the gallery, the viewer, settings, sync with the private repository through the GitHub REST
// API, the outbox for writes made offline, and the bridge that artifact pages talk to (runtime/hub.js).
import {clear, entries, read, remove, write} from "./lib/store.js";
import {BLOB_CACHE, BLOB_KEY, GitHubError, base64, blob, decodeBase64, encodePath, github} from "./lib/github.js";
import {callConnectorTool, listConnectorTools} from "./lib/mcp.js";

const ICONS = {
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3l6 6-3 1-4 4 1 5-2 2-4-4-5 5-1-1 5-5-4-4 2-2 5 1 4-4z"/></svg>',
  offline: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  moon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg>',
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3M4.6 4.6l2.1 2.1M17.3 17.3l2.1 2.1M4.6 19.4l2.1-2.1M17.3 6.7l2.1-2.1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>',
  pen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  // the menu's line icons
  home: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10.5L12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z"/></svg>',
  pinned: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 5.5 3 3V14H7v-1.5l3-3zM12 14v6"/></svg>',
  tag: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1 1 0 0 1 0 1.4l-7.3 7.3a1 1 0 0 1-1.4 0z"/><circle cx="8" cy="8" r="1.4"/></svg>',
  archive: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 5h17v4h-17zM5 9v10h14V9M10 13h4"/></svg>',
  storage: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/></svg>',
  folderLine: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.3l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v8.3A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/></svg>',
};
// the logos shown beside the connectors at these addresses, in Settings
const CONNECTOR_LOGOS = {"https://huggingface.co": "icons/huggingface.svg", "https://calendarmcp.googleapis.com": "icons/google-calendar.svg",
                         "https://mcp.notion.com": "icons/notion.svg"};
const ID = /^[A-Za-z0-9._-]{1,128}$/;
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const relative = new Intl.RelativeTimeFormat(undefined, {numeric: "auto"});

const app = {
  settings: null,          // {repo, branch, token, login, name}
  connectors: [],          // the MCP servers that pages call through hub.use("mcp"): [{name, url, headers}] (lib/mcp.js)
  theme: null,             // "light" or "dark" once chosen with the button at the top right; null follows the device
  tree: null,              // {etag, commit, fetchedAt, entries: [{path, type, sha, size}]}
  hub: {title: "Dashboard", folders: []},
  metas: new Map(),        // slug -> {meta, sha, tree, pending}
  kept: new Map(),         // slug -> {tree, at}
  error: null,
  syncedAt: null,
  refreshing: false,
  flushing: false,
  flushTimer: null,
  viewing: null,           // {slug, tree, latest, path, params, subscriptions}
  menuSlug: null,
  usage: null,             // {usage, quota}: what this device's storage holds and allows, as the browser estimates it
  galleryHash: null,       // the gallery view that the viewer's back button returns to
  separatorEdit: null,     // {id}: the separator the dialog adds (id null) or changes
  drag: {press: null, active: null, droppedAt: 0}, // a press on the main page, and what it drags
  folders: [],             // every folder, in the order of the main page, for the menus
  menuFolder: null,        // the folder whose menu is open
  notes: null,             // the open dashboard's comments: {slug, threads: Map id -> thread, found: ids the page found, or null}
  commenting: false,       // comment mode: a tap in the page chooses what to comment on (the comment button)
  listOpen: false,         // the list of all comments is open
  picked: null,            // what was chosen in the page for a new comment: {anchor: {value, text, tag, alt?, file?}, wider}
  thread: null,            // the id of the comment shown in the comment box
  menuEntry: null,         // the id of the comment or reply whose menu is open
  entryPress: null,        // {entry, pointerId, x, y, held, timer}: a finger or a pen pressed on a comment or a reply
  editing: null,           // {entry}: the entry edited in the reply box (its drawing changed when js-draw can undo something)
  // the drawing of the pen card, for the comment or reply of the comment box: js-draw's editor that holds it and its
  // toolbar (none until the card opens for it), the stored drawing of the entry being edited (loaded when the card
  // opens), and whether a pen was seen (palm rejection). Kept on the device (settings "ink"): the paper, and js-draw's
  // toolbar as it serializes itself (its pens).
  ink: {editor: null, toolbar: null, drawing: null, penSeen: false, paper: "lines", tools: null},
  inkSources: new Map(),   // path of a handwritten note's PNG -> the address the app shows it from
};

function escapeHtml(text) {
  return String(text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function currentTheme() {
  return app.theme ?? (darkQuery.matches ? "dark" : "light");
}

function applyTheme() {
  const theme = currentTheme();
  document.documentElement.dataset.theme = theme;
  for (const button of document.querySelectorAll('[data-action="theme"]')) {
    button.innerHTML = theme === "dark" ? ICONS.sun : ICONS.moon;
    button.title = theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme";
    button.setAttribute("aria-label", button.title);
  }
  document.querySelector("#frame").contentWindow?.postMessage({hub: 1, event: "theme", theme}, location.origin);
}

function showToast(text, actionLabel, action) {
  const toast = document.querySelector("#toast");
  toast.innerHTML = `<span>${escapeHtml(text)}</span>${actionLabel ? `<button type="button">${escapeHtml(actionLabel)}</button>` : ""}`;
  toast.hidden = false;
  toast.querySelector("button")?.addEventListener("click", action, {once: true});
  clearTimeout(showToast.timer);
  if (!actionLabel) showToast.timer = setTimeout(() => { toast.hidden = true; }, 4000);
}

// ---- reading the repository -------------------------------------------------------------------------------

async function refresh() {
  if (!app.settings || app.refreshing) return;
  app.refreshing = true;
  renderStatus();
  try {
    const response = await github(app.settings, `git/trees/${encodeURIComponent(app.settings.branch)}?recursive=1`, {etag: app.tree?.etag});
    if (response.status !== 304) {
      const listing = await response.json();
      if (listing.truncated) throw new Error("The repository lists too many files for one request.");
      app.tree = {etag: null, commit: listing.sha, fetchedAt: Date.now(),
                  entries: listing.tree.map(({path, type, sha, size}) => ({path, type, sha, size}))};
      await loadHubFiles();
      // the ETag only once the gallery holds this tree: a sync that fails before is repeated whole at the next one
      app.tree.etag = response.headers.get("ETag");
      await write("state", "tree", app.tree);
    }
    app.error = null;
    app.syncedAt = new Date();
  } catch (error) {
    app.error = error;
  } finally {
    app.refreshing = false;
    renderStatus();
  }
  if (!app.error) await flushOutbox();
}

async function loadHubFiles() {
  const byPath = new Map(app.tree.entries.map((e) => [e.path, e]));
  if (byPath.has("hub.json")) {
    // with the arrangement made on this device and not sent yet
    app.hub = {...JSON.parse(await (await blob(app.settings, byPath.get("hub.json").sha)).text()),
               ...(await read("outbox", "hub.json"))?.patch};
    await write("state", "hub", app.hub);
  }
  const folders = app.tree.entries.filter((e) => e.type === "tree" && /^artifacts\/[^/]+$/.test(e.path));
  const present = new Set();
  const changed = [];
  for (let i = 0; i < folders.length; i += 8) {
    await Promise.all(folders.slice(i, i + 8).map(async (folder) => {
      const slug = folder.path.slice("artifacts/".length);
      const entry = byPath.get(`artifacts/${slug}/artifact.json`);
      if (!entry) return;
      present.add(slug);
      const before = app.metas.get(slug);
      const record = before?.pending || before?.sha === entry.sha ? {...before, tree: folder.sha}
        : {meta: JSON.parse(await (await blob(app.settings, entry.sha)).text()), sha: entry.sha, tree: folder.sha};
      if (before?.tree !== folder.sha) changed.push(slug);
      app.metas.set(slug, record);
      await write("meta", slug, record);
      // the artifact's file list, so that the service worker needs no request to list them
      if (!(await read("manifests", folder.sha))) {
        const prefix = `artifacts/${slug}/`;
        const files = app.tree.entries.filter((e) => e.type === "blob" && e.path.startsWith(prefix))
          .map((e) => [e.path.slice(prefix.length), {sha: e.sha, size: e.size}]);
        await write("manifests", folder.sha, {files: Object.fromEntries(files)});
      }
    }));
  }
  for (const slug of [...app.metas.keys()].filter((s) => !present.has(s))) {
    app.metas.delete(slug);
    await remove("meta", slug);
  }
  renderGallery();
  for (const slug of changed.filter((s) => app.kept.has(s))) {
    keepOffline(slug, false).catch((error) => { app.error = error; renderStatus(); });
  }
  const viewing = app.viewing;
  if (viewing && changed.includes(viewing.slug) && app.metas.has(viewing.slug)) {
    const now = app.metas.get(viewing.slug).tree;
    if (viewing.latest && pageFilesKey(await read("manifests", viewing.tree)) !== pageFilesKey(await read("manifests", now))) {
      showToast("A new version of this artifact was published.", "Show it", () => openViewer(viewing.slug, null, viewing.path, viewing.params, true));
    }
    for (const collection of viewing.subscriptions) sendSnapshot(collection, false);
    loadThreads();
  }
}

// the page's own files, without its metadata, page data, files written since (assets/) and notes: they
// decide whether the page changed
function pageFilesKey(manifest) {
  return JSON.stringify(Object.entries(manifest?.files ?? {})
    .filter(([path]) => path !== "artifact.json" && !["db/", "assets/", "notes/"].some((area) => path.startsWith(area)))
    .map(([path, file]) => `${path}:${file.sha}`).sort());
}

// ---- page data --------------------------------------------------------------------------------------------

async function localDocs(slug, collection) {
  const prefix = `${slug}/${collection}/`;
  return (await entries("docs", prefix)).filter(([, record]) => record.data !== null)
    .map(([key, record]) => ({id: key.slice(prefix.length), data: record.data}));
}

// Bring the device's copy of a collection up to date with the repository's file list, then return it.
async function readCollection(slug, collection) {
  if (!app.tree) return {docs: await localDocs(slug, collection), fromCache: true};
  const prefix = `artifacts/${slug}/db/${collection}/`;
  const remote = new Map(app.tree.entries
    .filter((e) => e.type === "blob" && e.path.startsWith(prefix) && e.path.endsWith(".json") && !e.path.slice(prefix.length).includes("/"))
    .map((e) => [e.path.slice(prefix.length, -".json".length), e.sha]));
  let fromCache = false;
  try {
    for (const [key, record] of await entries("docs", `${slug}/${collection}/`)) {
      const id = key.slice(`${slug}/${collection}/`.length);
      // gone from the repository, and not written here since the file list was read
      if (!record.pending && !remote.has(id) && !(record.savedAt > app.tree.fetchedAt)) await remove("docs", key);
    }
    for (const [id, sha] of remote) {
      const record = await read("docs", `${slug}/${collection}/${id}`);
      if (record?.pending || record?.sha === sha) continue;
      const data = JSON.parse(await (await blob(app.settings, sha)).text());
      await write("docs", `${slug}/${collection}/${id}`, {data, sha, pending: false});
    }
  } catch (error) {
    fromCache = true;
  }
  return {docs: await localDocs(slug, collection), fromCache};
}

async function sendSnapshot(collection, cachedFirst) {
  const viewing = app.viewing;
  const frame = document.querySelector("#frame").contentWindow;
  if (cachedFirst) {
    frame.postMessage({hub: 1, event: "snapshot", collection, docs: await localDocs(viewing.slug, collection), fromCache: true}, location.origin);
  }
  const {docs, fromCache} = await readCollection(viewing.slug, collection);
  if (app.viewing === viewing) frame.postMessage({hub: 1, event: "snapshot", collection, docs, fromCache}, location.origin);
}

async function writeDoc(slug, collection, doc, op, data) {
  const key = `${slug}/${collection}/${doc}`;
  let record = await read("docs", key);
  if (!record && op === "update") {
    await readCollection(slug, collection);
    record = await read("docs", key);
  }
  const next = op === "delete" ? null : op === "update" ? {...(record?.data ?? {}), ...data} : data;
  await write("docs", key, {data: next, sha: record?.sha ?? null, pending: true});
  await write("outbox", `artifacts/${slug}/db/${collection}/${doc}.json`, {
    content: next === null ? null : `${JSON.stringify(next, null, 2)}\n`, docKey: key,
    message: `Data ${slug}: ${next === null ? "delete " : ""}${collection}/${doc}`,
  });
  flushSoon();
  renderStatus();
}

// ---- writing to the repository ------------------------------------------------------------------------------

function flushSoon() {
  clearTimeout(app.flushTimer);
  app.flushTimer = setTimeout(flushOutbox, 2000); // writes within two seconds go as one
}

async function flushOutbox() {
  clearTimeout(app.flushTimer);
  if (!app.settings || app.flushing || !navigator.onLine) return;
  app.flushing = true;
  let sent = 0;
  try {
    // a thread goes after the files it points to (a handwritten note's PNG and strokes), so that it is never read without them
    for (const [path, item] of (await entries("outbox")).sort(([, a], [, b]) => Boolean(a.thread) - Boolean(b.thread))) {
      const url = `contents/${encodePath(path)}`;
      let current = null;
      try {
        current = await (await github(app.settings, `${url}?ref=${encodeURIComponent(app.settings.branch)}`)).json();
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      // the new content: base64 already for a binary file (item.base64), else text; null deletes the file
      const content = item.base64 !== undefined ? null
        : item.thread ? `${JSON.stringify(mergeThread(current ? JSON.parse(decodeBase64(current.content)) : null, item.thread), null, 2)}\n`
        : item.patch ? (current ? `${JSON.stringify({...JSON.parse(decodeBase64(current.content)), ...item.patch}, null, 2)}\n` : null)
        : item.content;
      let saved = null;
      if (item.base64 !== undefined || content !== null) {
        saved = await (await github(app.settings, url, {method: "PUT", body: {message: item.message, content: item.base64 ?? base64(content),
          branch: app.settings.branch, ...(current ? {sha: current.sha} : {})}})).json();
      } else if (current) {
        await github(app.settings, url, {method: "DELETE", body: {message: item.message, sha: current.sha, branch: app.settings.branch}});
      }
      // a write queued while this one was on its way is sent at the next pass
      const queued = await read("outbox", path);
      const newer = Boolean(queued) && JSON.stringify(queued) !== JSON.stringify(item);
      if (!newer) await remove("outbox", path);
      if (item.docKey) {
        const record = await read("docs", item.docKey);
        if (content === null) await remove("docs", item.docKey);
        else if (record) await write("docs", item.docKey, {...record, sha: saved.content.sha, pending: newer, savedAt: Date.now()});
      }
      if (item.patch && saved) {
        const slug = path.split("/")[1];
        const record = app.metas.get(slug);
        if (record) {
          const updated = {...record, meta: newer ? record.meta : JSON.parse(content), sha: saved.content.sha, pending: newer};
          app.metas.set(slug, updated);
          await write("meta", slug, updated);
        }
      }
      sent += 1;
    }
    app.error = null;
  } catch (error) {
    app.error = error;
  } finally {
    app.flushing = false;
    renderStatus();
  }
  if (sent) await refresh();
}

async function organise(slug, patch) {
  const record = app.metas.get(slug);
  const updated = {...record, meta: {...record.meta, ...patch}, pending: true};
  app.metas.set(slug, updated);
  await write("meta", slug, updated);
  const path = `artifacts/${slug}/artifact.json`;
  const queued = await read("outbox", path);
  await write("outbox", path, {patch: {...(queued?.patch ?? {}), ...patch}, message: `Organise ${slug}`});
  renderGallery();
  renderStatus();
  flushSoon();
}

// ---- offline copies -----------------------------------------------------------------------------------------

async function keepOffline(slug, announce) {
  const record = app.metas.get(slug);
  const manifest = await read("manifests", record.tree);
  const files = Object.values(manifest.files);
  let done = 0;
  for (let i = 0; i < files.length; i += 6) {
    await Promise.all(files.slice(i, i + 6).map(async (file) => {
      await blob(app.settings, file.sha);
      done += 1;
      if (announce) showToast(`Downloading ${record.meta.title}: ${done} of ${files.length} files`);
    }));
  }
  app.kept.set(slug, {tree: record.tree, at: Date.now()});
  await write("kept", slug, app.kept.get(slug));
  await navigator.storage?.persist?.();
  if (announce) showToast(`${record.meta.title} is kept on this device.`);
  renderGallery();
  renderViewerBar();
  refreshUsage();
}

// Remove dashboards' files from the device. Their pictures and artifact.json stay, so that the gallery shows them
// offline, and so do the files that the dashboards still kept offline use.
async function clearOffline(slugs) {
  for (const slug of slugs) {
    app.kept.delete(slug);
    await remove("kept", slug);
  }
  const staying = new Set();
  for (const [slug, record] of app.metas) {
    for (const tree of new Set([record.tree, app.kept.get(slug)?.tree].filter(Boolean))) {
      for (const [path, file] of Object.entries((await read("manifests", tree))?.files ?? {})) {
        if (app.kept.has(slug) || path === "artifact.json" || path === record.meta.thumbnail?.light
            || path === record.meta.thumbnail?.dark) staying.add(file.sha);
      }
    }
  }
  const cache = await caches.open(BLOB_CACHE);
  for (const slug of slugs) {
    for (const file of Object.values((await read("manifests", app.metas.get(slug).tree))?.files ?? {})) {
      if (!staying.has(file.sha)) await cache.delete(`${BLOB_KEY}${file.sha}`);
    }
  }
  renderGallery();
  renderViewerBar();
  refreshUsage();
}

// what the files on this device take, shown beside Storage in the menu
async function refreshUsage() {
  const {usage = 0, quota = 0} = (await navigator.storage?.estimate?.()) ?? {};
  app.usage = {usage, quota};
  const count = document.querySelector("#storage-link .nav-count");
  if (count) count.textContent = formatBytes(usage);
}

function formatBytes(bytes) {
  return bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : bytes >= 2 ** 20 ? `${(bytes / 2 ** 20).toFixed(1)} MB`
    : `${Math.round(bytes / 2 ** 10)} KB`;
}

// ---- gallery ------------------------------------------------------------------------------------------------

function parseRoute() {
  const hash = location.hash || "#/";
  const artifact = /^#\/a\/([a-z0-9-]+)(?:@([0-9a-f]{40}))?(?:\/([^?]*))?(?:\?(.*))?$/.exec(hash);
  if (artifact) {
    return {view: "artifact", slug: artifact[1], tree: artifact[2] ?? null, path: artifact[3] ? decodeURIComponent(artifact[3]) : "",
            params: Object.fromEntries(new URLSearchParams(artifact[4] ?? ""))};
  }
  const listing = /^#\/(f|t)\/(.+)$/.exec(hash);
  if (listing) return {view: listing[1] === "f" ? "folder" : "tag", value: decodeURIComponent(listing[2])};
  return {view: {"#/pinned": "pinned", "#/tags": "tags", "#/archived": "archived", "#/settings": "settings", "#/storage": "storage"}[hash] ?? "home"};
}

function titleCard(meta) {
  const hue = [...(meta.folder ?? "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 200);
  return `<div class="title-card" style="--hue:${hue}"><span class="tc-kind">${escapeHtml((meta.kind ?? "page").replace(/-/g, " "))}</span>`
    + `<span class="tc-title">${escapeHtml(meta.title)}</span><span class="tc-folder">${escapeHtml(meta.folder)}</span></div>`;
}

// a dashboard's picture: its own thumbnail for the theme, else a title card
function pictureHtml(m, theme) {
  const thumb = m.thumbnail && (theme === "dark" && m.thumbnail.dark ? m.thumbnail.dark : m.thumbnail.light ?? m.thumbnail.dark);
  return thumb ? `<img loading="lazy" alt="" draggable="false" src="view/${m.slug}/${app.metas.get(m.slug).tree}/${encodePath(thumb)}">` : titleCard(m);
}

function whenText(iso) {
  if (!iso) return "";
  const seconds = (new Date(iso) - Date.now()) / 1000;
  for (const [unit, size] of [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]]) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return relative.format(0, "minute");
}

// A folder's subfolders, dashboards and separators ("" is the top level), in one list in the order kept in
// hub.json's layout, keyed as on the page: "f:" and a folder, "d:" and a dashboard's slug. Those the layout does
// not list come first: folders by name, then dashboards newest first. A layout saved before 2026-12-24 holds two
// lists, folders then dashboards, each after the folders or dashboards it does not list.
function folderContent(container, folderNames, live) {
  const stored = app.hub.layout?.[container] ?? {};
  const subfolders = [...folderNames].filter((name) => parentFolder(name) === container).sort().map((name) => `f:${name}`);
  const slugs = live.filter((m) => (m.folder ?? "") === container)
    .sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? "")).map((m) => `d:${m.slug}`);
  const lists = stored.items ? [[[...subfolders, ...slugs], stored.items]]
    : [[subfolders, (stored.folders ?? []).map((item) => typeof item === "string" ? `f:${item}` : item)],
       [slugs, (stored.dashboards ?? []).map((item) => typeof item === "string" ? `d:${item}` : item)]];
  return lists.flatMap(([present, kept]) => {
    const arranged = [...new Set(kept)].filter((item) => item?.separator !== undefined || present.includes(item));
    return [...present.filter((key) => !arranged.includes(key)), ...arranged];
  });
}

// the folder a folder sits in: "Research" for "Research/Spherical", "" (the top level) for "Research"
function parentFolder(name) {
  return name.slice(0, Math.max(0, name.lastIndexOf("/")));
}

// every folder in the order of the main page, each followed by the folders inside it
function folderOrder(container, folderNames, live) {
  return folderContent(container, folderNames, live).filter((item) => typeof item === "string" && item.startsWith("f:"))
    .map((item) => item.slice(2)).flatMap((name) => [name, ...folderOrder(name, folderNames, live)]);
}

// every folder in alphabetical order, each followed by the folders inside it, for the folder menus
function foldersByName(container) {
  return app.folders.filter((name) => parentFolder(name) === container).sort((a, b) => a.localeCompare(b))
    .flatMap((name) => [name, ...foldersByName(name)]);
}

// a line with its name on the left, among folders or among dashboards
function separatorHtml(item) {
  return `<div class="separator" data-key="s:${escapeHtml(item.id)}" data-action="separator"><span>${escapeHtml(item.separator)}</span></div>`;
}

// A dashboard's card. showFolder: in lists that mix folders (Pinned, a tag, Archive, search), the card names its folder.
function cardHtml(m, theme, showFolder) {
  return `<article class="card" data-key="d:${m.slug}" data-slug="${m.slug}">
      <a class="thumb" href="#/a/${m.slug}" draggable="false">${pictureHtml(m, theme)}</a>
      <div class="card-body">
        <a class="card-title" href="#/a/${m.slug}" draggable="false">${escapeHtml(m.title)}</a>
        <div class="card-meta"><span class="kind">${escapeHtml((m.kind ?? "page").replace(/-/g, " "))}</span>
          ${showFolder && m.folder ? `<span>${escapeHtml(m.folder)}</span>` : ""}<span>${escapeHtml(whenText(m.updated))}</span>
          ${m.pinned ? `<span class="flag" title="Pinned">${ICONS.pin}</span>` : ""}
          ${app.kept.has(m.slug) ? `<span class="flag" title="Kept offline">${ICONS.offline}</span>` : ""}</div>
      </div>
      <button class="icon more" type="button" data-action="menu" aria-label="Actions for ${escapeHtml(m.title)}">${ICONS.more}</button>
    </article>`;
}

function renderGallery() {
  if (app.drag.active) return; // the drop draws it
  const route = parseRoute();
  const all = [...app.metas.values()].map((r) => r.meta);
  const live = all.filter((m) => !m.archived);
  const theme = currentTheme();
  const words = document.querySelector("#search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const folderNames = new Set([...(app.hub.folders ?? []), ...live.map((m) => m.folder)].filter(Boolean));
  for (const name of [...folderNames]) name.split("/").forEach((_, i, parts) => folderNames.add(parts.slice(0, i + 1).join("/")));

  // the menu on the left, for going places: Home and Pinned, a line, Tags, Archive and Storage, a line, then the folders
  const usage = app.usage ?? {usage: 0, quota: 0};
  const views = [["home", "#/", ICONS.home, "Home", live.length], ["pinned", "#/pinned", ICONS.pinned, "Pinned", live.filter((m) => m.pinned).length],
                 null, ["tags", "#/tags", ICONS.tag, "Tags", ""], ["archived", "#/archived", ICONS.archive, "Archive", all.length - live.length],
                 ["storage", "#/storage", ICONS.storage, "Storage", formatBytes(usage.usage)], null];
  document.querySelector("#nav-views").innerHTML = views.map((view) => view === null ? '<hr class="nav-rule">'
    : `<a class="nav-item${route.view === view[0] || (view[0] === "tags" && route.view === "tag") ? " active" : ""}" href="${view[1]}"`
      + `${view[0] === "storage" ? ' id="storage-link"' : ""}>${view[2]}<span class="nav-label">${view[3]}</span><span class="nav-count">${view[4]}</span></a>`).join("");
  app.folders = folderOrder("", folderNames, live);
  renderFolderNav();
  document.querySelector(".brand").textContent = app.hub.title ?? "Dashboard";

  if (route.view === "storage") {
    renderStorage();
    return;
  }
  const gallery = document.querySelector("#gallery");
  const empty = !app.settings ? '<p class="empty">Open <a href="#/settings">Settings</a> to connect the app to your hub.</p>'
    : all.length === 0 ? '<p class="empty">Nothing published yet. Agents publish with <code>dashboard publish</code>.</p>'
    : '<p class="empty">No artifact matches.</p>';

  // Home and the folders, when not searching: the folders, dashboards and separators inside, in the order they were dragged into
  if ((route.view === "home" || route.view === "folder") && !words.length) {
    const container = route.view === "home" ? "" : route.value;
    const content = folderContent(container, folderNames, live);
    const parts = container ? container.split("/") : [];
    const path = `<h1 class="path">${container ? '<a href="#/" data-folder="">Home</a>' : "Home"}${parts.map((part, i) => {
      const name = parts.slice(0, i + 1).join("/");
      return '<span aria-hidden="true">›</span>' + (i === parts.length - 1 ? `<span>${escapeHtml(part)}</span>`
        : `<a href="#/f/${encodeURIComponent(name)}" data-folder="${escapeHtml(name)}">${escapeHtml(part)}</a>`);
    }).join("")}${container ? `<button class="icon pen" type="button" data-action="folder-menu" data-path="${escapeHtml(container)}"`
      + ` aria-label="Rename, move or delete this folder">${ICONS.pen}</button>` : ""}</h1>`;
    const inside = live.filter((m) => m.folder === container || m.folder?.startsWith(`${container}/`));
    const keepFolder = !container || !inside.length ? ""
      : inside.every((m) => app.kept.has(m.slug)) ? `<button type="button" class="head-button" data-action="clear-folder">${ICONS.offline}Clear this folder's offline copy</button>`
      : `<button type="button" class="head-button" data-action="keep-folder">${ICONS.offline}Keep this folder offline</button>`;
    // A folder's card shows a cascade of what it holds: its first dashboards in the order of its page, then the newest
    // of the folders inside it. The first is in front and the next two show behind it, or blank cards when it holds fewer.
    const itemsHtml = content.map((item) => {
      if (typeof item !== "string") return separatorHtml(item);
      if (item.startsWith("d:")) return cardHtml(app.metas.get(item.slice(2)).meta, theme, false);
      const name = item.slice(2);
      const held = live.filter((m) => m.folder === name || m.folder?.startsWith(`${name}/`));
      const stack = [...folderContent(name, folderNames, live).filter((key) => typeof key === "string" && key.startsWith("d:")).map((key) => key.slice(2)),
                     ...held.filter((m) => m.folder !== name).sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? "")).map((m) => m.slug)].slice(0, 3);
      const layers = [3, 2, 1].map((n) => stack[n - 1]
        ? `<span class="layer l${n}" data-slug="${stack[n - 1]}">${pictureHtml(app.metas.get(stack[n - 1]).meta, theme)}</span>`
        : `<span class="layer l${n} blank">${n === 1 ? ICONS.folderLine : ""}</span>`).join("");
      return `<a class="folder-tile" data-key="f:${escapeHtml(name)}" data-folder="${escapeHtml(name)}" href="#/f/${encodeURIComponent(name)}" draggable="false">`
        + `<span class="stack">${layers}</span><span class="ft-label"><span class="ft-name">${escapeHtml(name.split("/").pop())}</span>`
        + `<span class="ft-count">${held.length}</span></span></a>`;
    }).join("");
    gallery.innerHTML = `<div class="gallery-head">${path}${keepFolder}</div>`
      + (content.length ? `<div class="arranged" data-container="${escapeHtml(container)}">${itemsHtml}</div>`
        + '<button type="button" class="add-separator" data-action="add-separator">+ Separator</button>'
        : container ? '<p class="empty">This folder is empty.</p>' : empty);
    return;
  }

  // Tags: every tag of the dashboards, with how many have it
  if (route.view === "tags" && !words.length) {
    const tagCounts = new Map();
    for (const m of live) for (const tag of m.tags ?? []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    gallery.innerHTML = '<div class="gallery-head"><h1>Tags</h1></div>' + (tagCounts.size
      ? `<div class="tag-list">${[...tagCounts].sort().map(([tag, count]) => `<a class="tag" href="#/t/${encodeURIComponent(tag)}">`
        + `${ICONS.tag}<span>${escapeHtml(tag)}</span><span class="nav-count">${count}</span></a>`).join("")}</div>`
      : '<p class="empty">No tags yet. A dashboard gets tags from "Rename, move or tag" in its menu.</p>');
    return;
  }

  // Pinned, a tag, Archive and search results: every dashboard that matches, newest first
  const shown = all.filter((m) => {
    if (route.view === "archived" ? !m.archived : m.archived) return false;
    if (route.view === "pinned" && !m.pinned) return false;
    if (route.view === "tag" && !m.tags?.includes(route.value)) return false;
    const haystack = [m.slug, m.title, m.description, m.folder, ...(m.tags ?? [])].join(" ").toLowerCase();
    return words.every((w) => haystack.includes(w));
  }).sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? ""));
  const heading = route.view === "tag"
    ? `<h1 class="path"><a href="#/tags">Tags</a><span aria-hidden="true">›</span><span>${escapeHtml(route.value)}</span></h1>`
    : `<h1>${escapeHtml({pinned: "Pinned", archived: "Archive"}[route.view] ?? "Search")}</h1>`;
  gallery.innerHTML = `<div class="gallery-head">${heading}</div>`
    + (shown.length ? `<div class="grid">${shown.map((m) => cardHtml(m, theme, true)).join("")}</div>` : empty);
}

// The folders in the menu, in the order of the main page, or, while the search above them has words, the folders
// whose path has every word, named by their path
function renderFolderNav() {
  const route = parseRoute();
  const live = [...app.metas.values()].map((r) => r.meta).filter((m) => !m.archived);
  const words = document.querySelector("#folder-filter").value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = app.folders.filter((name) => words.every((word) => name.toLowerCase().includes(word)));
  document.querySelector("#nav-folders").innerHTML = shown.map((name) => {
    const count = live.filter((m) => m.folder === name || m.folder?.startsWith(`${name}/`)).length;
    const active = route.view === "folder" && route.value === name ? " active" : "";
    return `<a class="nav-item${active}" style="--depth:${words.length ? 0 : name.split("/").length - 1}" href="#/f/${encodeURIComponent(name)}">`
      + `${ICONS.folderLine}<span class="nav-label">${escapeHtml(words.length ? name.split("/").join(" / ") : name.split("/").pop())}</span>`
      + `<span class="nav-count">${count}</span></a>`;
  }).join("") || `<p class="nav-empty">${words.length ? "No folder matches." : "No folders yet."}</p>`;
}

// ---- storage ------------------------------------------------------------------------------------------------

function storageBarHtml(label, bytes, scale) {
  return `<span>${escapeHtml(label)}</span><div class="usage-bar"><i style="width:${bytes ? Math.max(1, 100 * bytes / scale) : 0}%"></i></div>`
    + `<span>${formatBytes(bytes)}</span>`;
}

// What the files on this device take, per top-level folder and per dashboard, each with a Clear button. A
// dashboard's size leaves out its picture and artifact.json, which a Clear keeps for the gallery.
async function renderStorage() {
  await refreshUsage();
  const {usage, quota} = app.usage;
  const persisted = await navigator.storage?.persisted?.();
  const cache = await caches.open(BLOB_CACHE);
  const cached = new Set((await cache.keys()).map((request) => request.url.slice(BLOB_KEY.length)));
  const current = new Set(); // every file of the dashboards' latest versions
  const sizes = new Map();   // git blob id -> bytes, for the files that a Clear removes
  const groups = new Map();  // top-level folder ("" for the top level) -> {shas, dashboards: [{meta, bytes}]}
  for (const record of app.metas.values()) {
    const files = Object.entries((await read("manifests", record.tree))?.files ?? {});
    for (const [, file] of files) current.add(file.sha);
    const removable = new Map(files.filter(([path, file]) => cached.has(file.sha) && path !== "artifact.json"
      && path !== record.meta.thumbnail?.light && path !== record.meta.thumbnail?.dark).map(([, file]) => [file.sha, file.size]));
    if (!removable.size) continue;
    const top = (record.meta.folder ?? "").split("/")[0];
    const group = groups.get(top) ?? {shas: new Set(), dashboards: []};
    for (const [sha, size] of removable) {
      sizes.set(sha, size);
      group.shas.add(sha);
    }
    group.dashboards.push({meta: record.meta, bytes: [...removable.values()].reduce((total, size) => total + size, 0)});
    groups.set(top, group);
  }
  let older = 0;
  for (const sha of cached) if (!current.has(sha)) older += (await (await cache.match(`${BLOB_KEY}${sha}`))?.blob())?.size ?? 0;
  const counted = [...sizes.values()].reduce((total, size) => total + size, 0) + older;
  const scale = Math.max(usage, counted, 1);
  const rows = [...groups].map(([top, group]) => ({top, dashboards: group.dashboards.sort((a, b) => b.bytes - a.bytes),
                                                   bytes: [...group.shas].reduce((total, sha) => total + sizes.get(sha), 0)}))
    .sort((a, b) => b.bytes - a.bytes);
  if (parseRoute().view !== "storage") return; // left the page while counting
  document.querySelector("#gallery").innerHTML = '<div class="gallery-head"><h1>Storage</h1></div>'
    + `<section class="panel"><div class="usage-bar wide"><i style="width:${quota ? Math.max(1, 100 * usage / quota) : 0}%"></i></div>`
    + `<p class="hint">${formatBytes(usage)} used of the ${formatBytes(quota)} that the browser allows. `
    + `${persisted ? "The browser keeps these files." : "The browser may remove these files when the device runs out of space."}</p>`
    + `<div class="storage-bars">${rows.map((row) => storageBarHtml(row.top || "Top level", row.bytes, scale)).join("")}`
    + `${storageBarHtml("Older versions", older, scale)}${storageBarHtml("The app, pictures and lists", Math.max(0, usage - counted), scale)}</div></section>`
    + '<section class="panel"><h2>On this device</h2>'
    + (rows.length ? "" : '<p class="hint">No dashboard has files on this device.</p>')
    + rows.map((row) => `<div class="storage-group"><div class="storage-row head"><strong>${escapeHtml(row.top || "Top level")}</strong>`
      + `<span>${formatBytes(row.bytes)}</span><button type="button" data-action="clear-group" data-folder="${escapeHtml(row.top)}">Clear</button></div>`
      + row.dashboards.map((d) => `<div class="storage-row"><a href="#/a/${d.meta.slug}">${escapeHtml(d.meta.title)}</a>`
        + `${app.kept.has(d.meta.slug) ? '<span class="hint">kept offline</span>' : ""}<span>${formatBytes(d.bytes)}</span>`
        + `<button type="button" data-action="clear-offline" data-slug="${d.meta.slug}">Clear</button></div>`).join("") + "</div>").join("")
    + `<div class="storage-row head"><strong>Older versions</strong><span>${formatBytes(older)}</span>`
    + '<button type="button" data-action="clear-older">Clear</button></div>'
    + '<div class="row"><button type="button" class="danger" data-action="clear-all">Remove downloaded files</button></div></section>';
}

async function renderStatus() {
  const waiting = (await entries("outbox")).length;
  const status = document.querySelector("#status");
  const error = app.error;
  // its dot: red for an error, amber while something waits or syncs, green once synced
  const busy = !app.settings || !navigator.onLine || app.refreshing || app.flushing || waiting;
  status.className = `status${error ? " bad" : busy ? " busy" : ""}`;
  status.textContent = !app.settings ? "Not set up"
    : error?.status === 401 ? "Token refused"
    : error?.retryAt ? `GitHub limit until ${error.retryAt.toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}`
    : !navigator.onLine ? (waiting ? `Offline, ${waiting} waiting` : "Offline")
    : app.refreshing || app.flushing ? "Syncing"
    : error ? "Sync failed"
    : waiting ? `${waiting} waiting`
    : app.syncedAt ? "Synced" : "";
  status.title = error ? error.message : app.syncedAt ? `Last sync ${app.syncedAt.toLocaleTimeString()}` : "";
}

// ---- viewer -------------------------------------------------------------------------------------------------

function openViewer(slug, tree, path, params, reload) {
  const record = app.metas.get(slug);
  const frame = document.querySelector("#frame");
  document.querySelector("#back").setAttribute("href", app.galleryHash
    ?? (record?.meta.folder ? `#/f/${encodeURIComponent(record.meta.folder)}` : "#/"));
  if (!record && !tree) {
    document.querySelector("#viewer-title").textContent = app.tree ? `No artifact named ${slug}` : "Loading…";
    frame.removeAttribute("src");
    return;
  }
  const shownTree = tree ?? record.tree;
  const entry = path || record?.meta.entry || "index.html";
  const before = app.viewing;
  const same = before?.slug === slug && before?.tree === shownTree && before?.path === entry && !reload;
  // page: the path of the page in the frame, once it has said hello; a link in the artifact may open another of its pages
  app.viewing = {slug, tree: shownTree, latest: !tree, path: entry, params, subscriptions: same ? before.subscriptions : new Set(),
                 page: same ? before.page : null};
  if (before?.slug !== slug) {
    Object.assign(app, {commenting: false, listOpen: false, picked: null, thread: null});
    document.querySelector("#comment-new").reset();
  }
  // the page reads its params from its own address as it starts (dash.params)
  const query = new URLSearchParams(params ?? {}).toString();
  const source = `view/${slug}/${shownTree}/${encodePath(entry)}${query ? `?${query}` : ""}`;
  if (reload || frame.getAttribute("src") !== source) frame.setAttribute("src", source);
  renderViewerBar();
  loadThreads();
}

function renderViewerBar() {
  const viewing = app.viewing;
  if (!viewing) return;
  const record = app.metas.get(viewing.slug);
  document.querySelector("#viewer-title").textContent = `${record?.meta.title ?? viewing.slug}${viewing.latest ? "" : " · older version"}`;
  const keep = document.querySelector("#keep");
  keep.textContent = app.kept.has(viewing.slug) ? "Clear offline copy" : "Keep offline";
  keep.disabled = !record;
  const menu = document.querySelector("#viewer-menu");
  menu.dataset.slug = viewing.slug;
  menu.disabled = !record;
  document.querySelector("#comments-button").disabled = !record;
}

// "Versions" in a dashboard's menu: Latest, then each publish or update before it, newest first
async function openVersions(slug) {
  const list = document.querySelector("#version-list");
  const latest = `<button type="button" data-action="version" data-version="" aria-current="${app.viewing?.slug === slug && app.viewing.latest}">Latest</button>`;
  list.innerHTML = `${latest}<p class="hint">Listing the versions…</p>`;
  document.querySelector("#version-sheet").showModal();
  try {
    const commits = await (await github(app.settings, `commits?path=${encodeURIComponent(`artifacts/${slug}`)}&sha=${encodeURIComponent(app.settings.branch)}&per_page=100`)).json();
    const published = commits.filter((c) => /^(Publish|Update|Squash) /.test(c.commit.message));
    list.innerHTML = latest + published.slice(1).map((c) => {
      const date = new Date(c.commit.committer.date).toLocaleString([], {dateStyle: "medium", timeStyle: "short"});
      return `<button type="button" data-action="version" data-version="commit:${c.sha}">${escapeHtml(date)}, ${c.commit.message.startsWith("Publish") ? "first published"
        : c.commit.message.startsWith("Squash") ? "all commits squashed" : "updated"}</button>`;
    }).join("");
  } catch (error) {
    list.querySelector(".hint").textContent = `Cannot list the versions: ${error.message}`;
  }
}

async function chooseVersion(slug, value) {
  if (value === "") {
    location.hash = `#/a/${slug}`;
    return;
  }
  try {
    const folder = await (await github(app.settings, `contents/artifacts?ref=${value.slice("commit:".length)}`)).json();
    const tree = folder.find((e) => e.name === slug)?.sha;
    if (tree) location.hash = `#/a/${slug}@${tree}`;
  } catch (error) {
    showToast(`Cannot open that version: ${error.message}`);
  }
}

// requests from the page in the viewer (runtime/hub.js)
async function answerPage(message) {
  const viewing = app.viewing;
  if (message.op === "hello") {
    const login = app.settings?.login ?? app.settings?.repo.split("/")[0] ?? "me";
    // a page loaded in the frame: comment mode as it is in the app, and the comments on this page
    viewing.page = typeof message.path === "string" ? message.path : viewing.path;
    app.picked = null;
    renderComments();
    document.querySelector("#frame").contentWindow.postMessage({hub: 1, event: "comment-mode", on: app.commenting}, location.origin);
    sendAnchors();
    return {user: {id: login, name: app.settings?.name || login}, params: viewing.params, theme: currentTheme()};
  }
  if (message.op === "params") {
    viewing.params = message.params;
    const query = new URLSearchParams(message.params).toString();
    history.replaceState(null, "", `#/a/${viewing.slug}${viewing.latest ? "" : `@${viewing.tree}`}${query ? `?${query}` : ""}`);
    return null;
  }
  if (message.op === "delete-asset") {
    if (!viewing.latest) throw Object.assign(new Error("An older version is read-only."), {code: "invalid_argument"});
    const parts = String(message.path ?? "").split("/");
    if (parts[0] !== "assets" || parts.length < 2 || parts.some((part) => part === "" || part === "." || part === "..")) {
      throw Object.assign(new Error("An asset is a path under assets/, e.g. assets/plots/loss.png."), {code: "invalid_argument"});
    }
    await write("outbox", `artifacts/${viewing.slug}/${parts.join("/")}`, {content: null, message: `Data ${viewing.slug}: delete ${parts.join("/")}`});
    flushSoon();
    renderStatus();
    return null;
  }
  if (message.op === "comment-picked") {
    // an element tapped in comment mode: the comment box opens on it
    const anchor = message.anchor;
    if (!app.commenting || typeof anchor?.value !== "string") return null;
    if (!app.picked) stopEditingEntry(); // a new comment box; Wider, or another element for the same comment, keeps the drawing
    app.picked = {anchor: {value: anchor.value.slice(0, 2000), text: String(anchor.text ?? "").slice(0, 200), tag: String(anchor.tag ?? "").slice(0, 40),
                           ...(typeof anchor.alt === "string" ? {alt: anchor.alt.slice(0, 300), file: String(anchor.file ?? "").slice(0, 500)} : {})},
                  wider: Boolean(message.wider)};
    app.thread = null;
    renderComments();
    document.querySelector("#comment-new").text.focus();
    return null;
  }
  if (message.op === "comment-open") {
    // a comment's marker tapped: the comment and its replies in the comment box
    if (!app.commenting || !app.notes?.threads.has(message.id)) return null;
    if (app.thread !== message.id) stopEditingEntry();
    app.thread = message.id;
    app.picked = null;
    renderComments();
    return null;
  }
  if (message.op === "comment-escape") {
    if (app.picked || app.thread) closeCommentBox();
    else setCommenting(false);
    return null;
  }
  if (message.op === "anchored") {
    if (app.notes?.slug === viewing.slug && Array.isArray(message.found)) {
      app.notes.found = new Set(message.found);
      renderComments();
    }
    return null;
  }
  if (message.op === "mcp-call") {
    if (typeof message.server !== "string" || typeof message.tool !== "string") {
      throw Object.assign(new Error("callTool takes the connector's name and the tool's name."), {code: "bad_request"});
    }
    return callConnectorTool(viewing.slug, message.server, message.tool, message.input, message.cache);
  }
  if (message.op === "mcp-list") return listConnectorTools(message.server);
  if (!ID.test(message.collection ?? "") || (message.doc !== undefined && !ID.test(message.doc))) {
    throw Object.assign(new Error("Collection and document ids are letters, digits, '.', '_' and '-', at most 128."), {code: "invalid_argument"});
  }
  if (message.op === "subscribe") {
    viewing.subscriptions.add(message.collection);
    sendSnapshot(message.collection, true);
    return null;
  }
  if (message.op === "unsubscribe") {
    viewing.subscriptions.delete(message.collection);
    return null;
  }
  if (message.op === "get") return readCollection(viewing.slug, message.collection);
  if (message.op === "set" || message.op === "update" || message.op === "delete") {
    if (!viewing.latest) throw Object.assign(new Error("An older version is read-only."), {code: "invalid_argument"});
    if (message.op !== "delete" && (typeof message.data !== "object" || message.data === null || Array.isArray(message.data))) {
      throw Object.assign(new Error("A document is a JSON object."), {code: "invalid_argument"});
    }
    await writeDoc(viewing.slug, message.collection, message.doc, message.op, message.data);
    for (const collection of viewing.subscriptions) if (collection === message.collection) sendSnapshot(collection, false);
    return null;
  }
  throw Object.assign(new Error(`The hub does not know the request ${message.op}.`), {code: "unimplemented"});
}

window.addEventListener("message", async (event) => {
  const frame = document.querySelector("#frame");
  if (event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.hub !== 1 || !app.viewing) return;
  let answer;
  try {
    answer = {ok: true, result: await answerPage(event.data)};
  } catch (error) {
    answer = {ok: false, error: {code: error.code ?? "unavailable", message: error.message, server: error.server,
                                 retryable: error.retryable, result: error.result}};
  }
  event.source.postMessage({hub: 1, re: event.data.id, ...answer}, location.origin);
});

// ---- comments -------------------------------------------------------------------------------------------------
// One thread per file, artifacts/<slug>/notes/<id>.json: {id, status, created, anchor, entries}. The anchor is the
// element commented on: a W3C Web Annotation CSS Selector {type: "CssSelector", value} with the start of the
// element's text and its tag, and the page's path and tree. In comment mode (the comment button) a tap in the page
// chooses an element (runtime/hub.js), and the comment box opens docked at the bottom of the page view.

// The open dashboard's comment threads: counted on the comment button, listed, and marked in the page
async function loadThreads() {
  const viewing = app.viewing;
  if (!viewing) return;
  const prefix = `artifacts/${viewing.slug}/notes/`;
  const threads = new Map();
  for (const entry of app.tree?.entries ?? []) {
    const name = entry.path.slice(prefix.length);
    if (entry.type !== "blob" || !entry.path.startsWith(prefix) || !name.endsWith(".json") || name.includes("/")) continue;
    try {
      threads.set(name.slice(0, -".json".length), {...JSON.parse(await (await blob(app.settings, entry.sha)).text()), id: name.slice(0, -".json".length)});
    } catch {
      // not on this device with GitHub out of reach, or not JSON: left out until it can be read
    }
  }
  // with what this device wrote and has not sent yet: changes, and threads deleted
  for (const [path, item] of await entries("outbox", prefix)) {
    const id = path.slice(prefix.length, -".json".length);
    if (item.thread) threads.set(id, mergeThread(threads.get(id), item.thread));
    else if (item.content === null && !id.includes("/")) threads.delete(id);
  }
  if (app.viewing !== viewing) return;
  app.notes = {slug: viewing.slug, threads, found: app.notes?.slug === viewing.slug ? app.notes.found : null};
  renderComments();
  sendAnchors();
}

// A thread with a change written on this device: new entries join by id, oldest first; an entry edited or deleted
// (edited, deleted: when) later than the copy it meets replaces it; the entries of removed go; other fields are replaced
function mergeThread(current, change) {
  const {removed = [], ...fields} = change;
  const merged = (current?.entries ?? []).filter((e) => !removed.includes(e.id));
  for (const entry of fields.entries ?? []) {
    const index = merged.findIndex((e) => e.id === entry.id);
    if (index < 0) merged.push(entry);
    else if ((entry.deleted ?? entry.edited ?? "") > (merged[index].deleted ?? merged[index].edited ?? "")) merged[index] = entry;
  }
  return {...current, ...fields, entries: merged.sort((a, b) => String(a.at).localeCompare(String(b.at)))};
}

// Keep a change to a thread on this device and send it with the other writes: a new thread, a reply, an edit, a
// deletion (removed: the ids of the entries deleted) or a status. A change still queued is merged with it, its removed
// with them, and at sending the thread is merged with GitHub's copy.
async function saveThread(slug, change, message) {
  const path = `artifacts/${slug}/notes/${change.id}.json`;
  const queued = await read("outbox", path);
  await write("outbox", path, {thread: queued ? {...mergeThread(queued.thread, change), removed: [...(queued.thread.removed ?? []), ...(change.removed ?? [])]}
    : change, message});
  flushSoon();
  renderStatus();
  await loadThreads();
}

// a comment or a reply written on this device
function newEntry(text) {
  return {id: `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`, author: app.settings?.name || (app.settings?.login ?? app.settings?.repo.split("/")[0] ?? "me"),
          at: new Date().toISOString(), text};
}

// The comments on the page shown, for the page to find their elements and mark the open ones (runtime/hub.js)
function sendAnchors() {
  const viewing = app.viewing;
  if (!viewing?.page || app.notes?.slug !== viewing.slug) return;
  const anchors = [...app.notes.threads.values()]
    .filter((t) => t.anchor?.type === "CssSelector" && t.anchor.path === viewing.page)
    .map((t) => ({id: t.id, value: t.anchor.value, text: t.anchor.text ?? "", tag: t.anchor.tag ?? "", open: t.status !== "resolved",
                  initial: String(t.entries?.[0]?.author ?? "?").trim().charAt(0).toUpperCase(),
                  title: `${t.entries?.[0]?.author ?? ""}: ${t.entries?.[0]?.deleted ? "Deleted" : t.entries?.[0]?.text || (t.entries?.[0]?.ink ? "Handwritten note" : "")}`.slice(0, 200)}));
  document.querySelector("#frame").contentWindow.postMessage({hub: 1, event: "comments", anchors}, location.origin);
}

// Comment mode on or off: in the page, a tap chooses what to comment on, and the comments' markers show
function setCommenting(on) {
  Object.assign(app, {commenting: on, picked: null, thread: null, listOpen: on && app.listOpen});
  document.querySelector("#frame").contentWindow.postMessage({hub: 1, event: "comment-mode", on}, location.origin);
  renderComments();
}

// The comment box closed: the element chosen in the page is let go, and the drawing of the pen card with it
function closeCommentBox() {
  app.picked = null;
  app.thread = null;
  stopEditingEntry();
  document.querySelector("#frame").contentWindow.postMessage({hub: 1, event: "comment-pick", action: "clear"}, location.origin);
  renderComments();
}

// The reply box back to a reply, from the entry it was editing, and the drawing of the pen card gone
function stopEditingEntry() {
  if (app.editing) document.querySelector("#comment-reply").reset();
  app.editing = null;
  resetInk();
}

// The menu of a comment or a reply of the comment box: Edit, and Delete
function openEntryMenu(entryId) {
  const entries = app.notes.threads.get(app.thread).entries;
  const entry = entries.find((e) => e.id === entryId);
  if (!entry || entry.deleted) return;
  app.menuEntry = entryId;
  const dialog = document.querySelector("#entry-actions");
  dialog.querySelector("h2").textContent = `${entry === entries[0] ? "Comment" : "Reply"} by ${entry.author}`;
  dialog.showModal();
}

// A comment or a reply edited in the reply box, which saves it: its text there, and its drawing, read back from this
// device's outbox or from the repository, in the pen card, which opens with it
async function editEntry(entryId) {
  const entry = app.notes.threads.get(app.thread).entries.find((e) => e.id === entryId);
  let drawing = null;
  if (entry.ink) {
    const path = `artifacts/${app.viewing.slug}/${entry.ink.strokes}`;
    try {
      const queued = await read("outbox", path);
      const file = app.tree?.entries.find((e) => e.path === path && e.type === "blob");
      drawing = JSON.parse(queued?.content ?? await (await blob(app.settings, file.sha)).text());
    } catch {
      showToast("Its drawing cannot be read now: it is not on this device and GitHub is out of reach.");
      return;
    }
  }
  stopEditingEntry();
  app.editing = {entry: entryId};
  Object.assign(app.ink, {drawing, paper: drawing?.paper ?? app.ink.paper});
  const form = document.querySelector("#comment-reply");
  form.text.value = entry.text ?? "";
  renderComments();
  if (entry.ink) form.querySelector("[data-action='ink-open']").click();
  else form.text.focus();
}

// A comment or a reply deleted, with its drawing's files. The comment, while replies follow it, stays as Deleted; a
// thread left with no entry but a deleted one goes, its file with it.
async function deleteEntry(entryId) {
  const slug = app.viewing.slug;
  const thread = app.notes.threads.get(app.thread);
  const entry = thread.entries.find((e) => e.id === entryId);
  const message = `Comment ${slug}: delete ${entryId}`;
  if (app.editing?.entry === entryId) stopEditingEntry();
  for (const file of entry.ink ? [entry.ink.png, entry.ink.strokes] : []) await write("outbox", `artifacts/${slug}/${file}`, {content: null, message});
  if (!thread.entries.some((e) => e.id !== entryId && !e.deleted)) {
    await write("outbox", `artifacts/${slug}/notes/${thread.id}.json`, {content: null, message: `Comment ${slug}: delete ${thread.id}`});
    closeCommentBox();
    flushSoon();
    renderStatus();
    await loadThreads();
  }
  else if (entry === thread.entries[0]) {
    await saveThread(slug, {id: thread.id, entries: [{id: entry.id, author: entry.author, at: entry.at, text: "", deleted: new Date().toISOString()}]}, message);
  }
  else await saveThread(slug, {id: thread.id, removed: [entryId]}, message);
}

// What a comment is on, in words: the start of its element's text, or the kind of element
function describeTarget(anchor) {
  const text = String(anchor?.text ?? "");
  if (text) return `“${text.length > 100 ? `${text.slice(0, 100)}…` : text}”`;
  return {img: "An image", svg: "A drawing", canvas: "A canvas", video: "A video", figure: "A figure", table: "A table"}[anchor?.tag]
    ?? (anchor?.tag ? `A ${anchor.tag} element` : "The page");
}

// where a comment is, when not on an element of the page shown
function placeOfComment(thread) {
  const viewing = app.viewing;
  if (thread.anchor?.path && viewing?.page && thread.anchor.path !== viewing.page) return ` (on ${thread.anchor.path})`;
  return thread.status !== "resolved" && app.notes?.found && !app.notes.found.has(thread.id) ? " (not found on the page)" : "";
}

// a comment in the list of all comments: what it is on, its first words, its replies
function commentRow(thread) {
  const first = thread.entries?.[0];
  const replies = (thread.entries?.length ?? 1) - 1;
  return `<button type="button" class="comment-row" data-action="comment-show" data-thread="${escapeHtml(thread.id)}">`
    + `<span class="comment-target">${escapeHtml(describeTarget(thread.anchor) + placeOfComment(thread))}</span>`
    + `<span class="text"><strong>${escapeHtml(first?.author ?? "")}</strong> ${escapeHtml(first?.deleted ? "Deleted" : first?.text || (first?.ink ? "Handwritten note" : ""))}</span>`
    + `<span class="entry-head">${escapeHtml(whenText(first?.at))}${replies ? ` · ${replies} ${replies === 1 ? "reply" : "replies"}` : ""}</span></button>`;
}

// The comment button and its count, the comment-mode bar, the comment box and the list of all comments
function renderComments() {
  const viewing = app.viewing;
  const threads = app.notes && app.notes.slug === viewing?.slug
    ? [...app.notes.threads.values()].sort((a, b) => String(a.created).localeCompare(String(b.created))) : [];
  const open = threads.filter((t) => t.status !== "resolved");
  const resolved = threads.filter((t) => t.status === "resolved");
  const button = document.querySelector("#comments-button");
  button.setAttribute("aria-pressed", String(app.commenting));
  button.setAttribute("aria-label", app.commenting ? "Done commenting" : open.length ? `Comment (${open.length} open)` : "Comment");
  button.querySelector(".badge").textContent = String(open.length);
  button.querySelector(".badge").hidden = !open.length;
  document.querySelector("#comment-bar").hidden = !app.commenting;
  document.querySelector("#comment-bar [data-action='comment-list']").textContent = `All comments (${threads.length})`;
  // the comment box: a new comment on the element chosen, or a comment with its replies
  const shown = app.thread ? app.notes?.threads.get(app.thread) : null;
  document.querySelector("#comment-card").hidden = !app.commenting || !(app.picked || shown);
  const form = document.querySelector("#comment-new");
  form.hidden = !app.picked;
  if (app.picked) {
    form.querySelector(".comment-target").textContent = describeTarget(app.picked.anchor);
    form.querySelector("[data-action='comment-wider']").hidden = !app.picked.wider;
  }
  const thread = document.querySelector("#comment-thread");
  thread.hidden = !shown;
  if (shown) {
    thread.querySelector(".comment-target").textContent = describeTarget(shown.anchor) + placeOfComment(shown);
    // a handwritten entry shows its PNG (showInk), with its typed text when it has some; each entry has its menu (Edit,
    // Delete), but a comment deleted while its replies stay, which shows as Deleted
    thread.querySelector(".entries").innerHTML = (shown.entries ?? []).map((e) => {
      const png = e.ink?.png ? `artifacts/${viewing.slug}/${e.ink.png}` : null;
      return `<div class="entry${app.editing?.entry === e.id ? " editing" : ""}" data-entry="${escapeHtml(e.id)}"><div class="entry-head">`
        + `<span><strong>${escapeHtml(e.author)}</strong> · ${escapeHtml(whenText(e.at))}${e.edited ? " · edited" : ""}</span>`
        + `${e.deleted ? "" : `<button class="icon entry-more" type="button" data-action="entry-menu" aria-label="Edit or delete">${ICONS.more}</button>`}</div>`
        + `${e.deleted ? '<p class="hint">Deleted</p>' : e.text || !png ? `<p>${escapeHtml(e.text)}</p>` : ""}`
        + `${png ? `<img class="ink" alt="Handwritten note" data-ink="${escapeHtml(png)}"${app.inkSources.has(png) ? ` src="${escapeHtml(app.inkSources.get(png))}"` : ""}>` : ""}</div>`;
    }).join("");
    for (const image of thread.querySelectorAll("img[data-ink]:not([src])")) showInk(image);
    thread.querySelector("[data-action='comment-status']").textContent = shown.status === "resolved" ? "Reopen" : "Resolve";
    // the reply box, or the box of the entry being edited
    const reply = thread.querySelector("#comment-reply");
    reply.text.placeholder = app.editing ? "Edit" : "Reply";
    reply.text.setAttribute("aria-label", app.editing ? "Edit" : "Reply");
    reply.querySelector("[data-action='entry-edit-cancel']").hidden = !app.editing;
    reply.querySelector("button[type=submit]").textContent = app.editing ? "Save" : "Send";
  }
  renderInk();
  // the list: the open comments, then the resolved ones, folded
  const list = document.querySelector("#comments");
  list.hidden = !app.commenting || !app.listOpen;
  if (list.hidden) return;
  const unfolded = list.querySelector("details")?.open;
  document.querySelector("#comment-list").innerHTML = (open.length ? open.map(commentRow).join("") : '<p class="hint">No open comments.</p>')
    + (resolved.length ? `<details${unfolded ? " open" : ""}><summary>Resolved (${resolved.length})</summary>${resolved.map(commentRow).join("")}</details>` : "");
}

// ---- handwritten notes ------------------------------------------------------------------------------------------
// The pen card: a page over the whole screen, to write a comment or a reply by hand (S Pen, finger or mouse) with
// js-draw (github.com/personalizedrefrigerator/js-draw, MIT): its editor, and its toolbar of pens, highlighter, eraser,
// selection, text, images, undo and redo. The page is the pen card's paper, white, lined or squared with a margin, or
// blank, and it stays where it is: js-draw's panning and zooming are off, and its hand and page buttons are left out of
// its toolbar. A drawing waits in js-draw's editor until the comment or reply is sent, so closing the card (Close,
// Escape, the back gesture) loses nothing; Cancel in the comment box discards it, and the next drawing gets a new
// editor. Sent, it is two files beside the thread, notes/<thread>/<entry>.png and .json (js-draw's SVG of it), and the
// entry's ink: {png, strokes, paper}.

// what the pen card's drawing holds: strokes, text and images, the components js-draw lets one select. A drawing loaded
// from its SVG also has two that are not drawn: the SVG's own attributes and its style sheet, kept for js-draw's next SVG.
function inkComponents() {
  return app.ink.editor?.image.getAllComponents().filter((component) => component.isSelectable()) ?? [];
}

// The pen card's own controls, and the comment box's pen buttons: pressed while a drawing waits to go with the comment or reply
function renderInk() {
  const ink = app.ink;
  const dialog = document.querySelector("#ink");
  const drawn = inkComponents().length > 0;
  dialog.querySelector(".paper").dataset.paper = ink.paper;
  for (const button of dialog.querySelectorAll("[data-action='ink-paper']")) button.setAttribute("aria-pressed", String(button.dataset.paper === ink.paper));
  dialog.querySelector("[data-action='ink-send']").disabled = !drawn;
  for (const form of [document.querySelector("#comment-new"), document.querySelector("#comment-reply")]) {
    form.querySelector("[data-action='ink-open']").setAttribute("aria-pressed", String(drawn));
    form.text.required = !drawn; // a drawing goes without typed text
  }
}

// A new comment box starts with no drawing: js-draw's editor goes, and the pen card makes a new one when it opens. Its
// canvases are emptied first, as js-draw's copy and paste listeners on the document keep a removed editor. The paper,
// js-draw's pens, and whether a pen was seen stay.
function resetInk() {
  for (const canvas of app.ink.editor?.getRootElement().querySelectorAll("canvas") ?? []) canvas.width = canvas.height = 0;
  app.ink.editor?.remove();
  Object.assign(app.ink, {editor: null, toolbar: null, drawing: null});
  renderInk();
}

// the paper and js-draw's toolbar (its pens: their kinds, widths and colours) stay on this device
function keepInkSettings() {
  write("settings", "ink", {paper: app.ink.paper, tools: app.ink.tools});
}

// A drawing sent with a comment or a reply, beside its thread: js-draw's SVG of it, and a PNG for agents to read. The PNG
// is the drawing alone on white, cropped to it with a margin; its long edge is between 400 and 1568 pixels, the most a
// model reads without downscaling it (platform.claude.com/docs/en/build-with-claude/vision, "Resolution and token cost").
async function saveInk(slug, thread, entry, drawing) {
  const box = jsdraw.Rect2.union(...drawing.components.map((component) => component.getBBox()));
  const [width, height] = [box.w + 32, box.h + 32];
  const scale = Math.min(1568 / Math.max(width, height), Math.max(1, 400 / Math.max(width, height)));
  // drawn by js-draw's canvas renderer on a canvas of its own, scaled up to the PNG's pixels, the drawing 16 pixels in
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  const viewport = new jsdraw.Viewport(() => {});
  viewport.updateScreenSize(jsdraw.Vec2.of(width, height));
  viewport.resetTransform(jsdraw.Mat33.translation(jsdraw.Vec2.of(16 - box.x, 16 - box.y)));
  const renderer = new jsdraw.CanvasRenderer(context, viewport);
  for (const component of drawing.components) component.render(renderer);
  const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  const folder = `notes/${thread}`;
  await write("outbox", `artifacts/${slug}/${folder}/${entry}.png`,
              {base64: base64(new Uint8Array(await png.arrayBuffer())), message: `Comment ${slug}: handwriting ${entry}`});
  await write("outbox", `artifacts/${slug}/${folder}/${entry}.json`,
              {content: `${JSON.stringify({width: drawing.width, height: drawing.height, paper: drawing.paper, svg: drawing.svg})}\n`,
               message: `Comment ${slug}: strokes of ${entry}`});
  return {png: `${folder}/${entry}.png`, strokes: `${folder}/${entry}.json`, paper: drawing.paper};
}

// A handwritten note's PNG in the comment box: from this device until it is sent, then from GitHub (cached by its blob id)
async function showInk(image) {
  const path = image.dataset.ink;
  try {
    if (!app.inkSources.has(path)) {
      const queued = await read("outbox", path);
      const file = app.tree?.entries.find((e) => e.path === path && e.type === "blob");
      if (!queued?.base64 && !file) return; // neither sent nor on this device: shown after the next sync
      app.inkSources.set(path, queued?.base64 ? `data:image/png;base64,${queued.base64}`
        : URL.createObjectURL(await (await blob(app.settings, file.sha)).blob()));
    }
    image.src = app.inkSources.get(path);
  } catch {
    // GitHub out of reach: the note shows once it can be fetched
  }
}

// ---- settings -----------------------------------------------------------------------------------------------

function renderSettings() {
  const form = document.querySelector("#settings-form");
  form.repo.value = app.settings?.repo ?? "";
  form.branch.value = app.settings?.branch ?? "main";
  form.token.value = "";
  form.token.placeholder = app.settings?.token ? "Saved on this device; type a new one to replace it" : "github_pat_…";
  form.token.required = !app.settings?.token;
  form.name.value = app.settings?.name ?? "";
  document.querySelector("#connector-list").innerHTML = app.connectors.map((connector) =>
    `<div class="connector-row"><span>${CONNECTOR_LOGOS[new URL(connector.url).origin]
      ? `<img class="connector-logo" src="${CONNECTOR_LOGOS[new URL(connector.url).origin]}" alt="">` : ""}`
    + `<strong>${escapeHtml(connector.name)}</strong> ${escapeHtml(new URL(connector.url).host)}</span>`
    + `<button type="button" data-connector="${escapeHtml(connector.name)}">Remove</button></div>`).join("")
    || '<p class="hint">None yet.</p>';
  document.querySelector("#google-redirect").textContent = location.origin + location.pathname;
}

// The connectors, kept on the device. The app then starts again, as the security policy that lets it reach their
// addresses is written when the service worker serves the app (sw.js).
async function saveConnectors(connectors) {
  await write("settings", "connectors", connectors);
  location.reload();
}

async function saveSettings(form) {
  const result = document.querySelector("#settings-result");
  const values = Object.fromEntries(new FormData(form));
  const candidate = {repo: values.repo.trim(), branch: values.branch.trim() || "main", token: values.token.trim() || app.settings?.token,
                     name: values.name.trim(), login: app.settings?.login};
  result.textContent = "Checking the repository…";
  try {
    await github(candidate, `branches/${encodeURIComponent(candidate.branch)}`);
    const user = await fetch("https://api.github.com/user", {headers: {Authorization: `Bearer ${candidate.token}`}, cache: "no-store"});
    candidate.login = user.ok ? (await user.json()).login : candidate.repo.split("/")[0];
  } catch (error) {
    result.textContent = error.status === 404 ? "The repository or branch was not found, or the token cannot read it."
      : error.status === 401 ? "GitHub refused the token." : `GitHub answered: ${error.message}`;
    return;
  }
  if (app.settings && app.settings.repo !== candidate.repo) {
    for (const store of ["state", "meta", "manifests", "docs", "outbox", "kept"]) await clear(store);
    app.tree = null;
    app.metas.clear();
    app.kept.clear();
  }
  app.settings = candidate;
  await write("settings", "settings", candidate);
  result.textContent = "Saved.";
  location.hash = "#/";
  await refresh();
}

// ---- actions ------------------------------------------------------------------------------------------------

function openActions(slug) {
  const meta = app.metas.get(slug).meta;
  app.menuSlug = slug;
  const dialog = document.querySelector("#actions");
  dialog.querySelector("h2").textContent = meta.title;
  dialog.querySelector('[data-action="pin"]').textContent = meta.pinned ? "Unpin" : "Pin";
  dialog.querySelector('[data-action="archive"]').textContent = meta.archived ? "Unarchive" : "Archive";
  dialog.querySelector('[data-action="keep"]').textContent = app.kept.has(slug) ? "Clear offline copy" : "Keep offline";
  dialog.querySelector('[data-action="copy-update"]').hidden = !meta.source?.update;
  dialog.showModal();
}

function openEditor(slug) {
  const meta = app.metas.get(slug).meta;
  app.menuSlug = slug;
  const form = document.querySelector("#edit-form");
  form.title.value = meta.title;
  form.folder.value = meta.folder ?? "";
  const picker = form.querySelector(".folder-picker");
  picker.querySelector(".picker-query").value = "";
  renderFolderPicker(picker);
  form.tags.value = (meta.tags ?? []).join(", ");
  form.description.value = meta.description ?? "";
  document.querySelector("#edit").showModal();
  picker.querySelector('[aria-selected="true"]')?.scrollIntoView({block: "nearest"});
}

function openFolderActions(path) {
  app.menuFolder = path;
  const dialog = document.querySelector("#folder-actions");
  dialog.querySelector("h2").textContent = path;
  dialog.showModal();
}

// a folder's name once the folder `from` has moved to `to`
function relocatedName(name, from, to) {
  return name !== from && !name.startsWith(`${from}/`) ? name : [to, name.slice(from.length + 1)].filter(Boolean).join("/");
}

// Move the folder `from`, with everything inside it, to `to` ("" is the top level): a rename, a move, or, with `to`
// the folder above, a delete that moves its content up. The dashboards inside follow, and hub.json's folders and
// layout keep in step; where two arrangements meet, the one already in place stays.
async function relocateFolder(from, to) {
  for (const [slug, record] of app.metas) {
    const folder = record.meta.folder ?? "";
    if (relocatedName(folder, from, to) !== folder) await organise(slug, {folder: relocatedName(folder, from, to)});
  }
  const containers = Object.entries(app.hub.layout ?? {});
  const layout = {};
  for (const [container, blocks] of [...containers.filter(([name]) => relocatedName(name, from, to) === name),
                                     ...containers.filter(([name]) => relocatedName(name, from, to) !== name)]) {
    const key = relocatedName(container, from, to);
    if (key in layout) continue;
    // a layout saved before 2026-12-24 keeps its two lists
    layout[key] = blocks.items
      ? {items: [...new Set(blocks.items.map((item) => typeof item === "string" && item.startsWith("f:") ? `f:${relocatedName(item.slice(2), from, to)}` : item))]
          .filter((item) => item !== `f:${key}` && item !== "f:")}
      : {...blocks, folders: [...new Set((blocks.folders ?? []).map((item) => typeof item === "string" ? relocatedName(item, from, to) : item))]
          .filter((item) => item !== key && item !== "")};
  }
  await saveHub({folders: [...new Set((app.hub.folders ?? []).map((name) => relocatedName(name, from, to)).filter(Boolean))], layout});
  const route = parseRoute();
  if (route.view === "folder" && relocatedName(route.value, from, to) !== route.value) {
    const now = relocatedName(route.value, from, to);
    location.hash = now ? `#/f/${encodeURIComponent(now)}` : "#/";
  }
}

// A folder menu with a search bar, in "Rename, move or tag" and in a folder's "Rename or move": the folders that
// match the search, in alphabetical order, a line, then No folder (the top level). A search that names no folder
// offers it as a new one.
// picker.dataset.exclude: a folder that cannot be chosen, nor any folder inside it.
function renderFolderPicker(picker) {
  const chosen = picker.querySelector('input[type="hidden"]').value;
  const query = picker.querySelector(".picker-query").value.trim().replace(/^\/+|\/+$/g, "");
  const exclude = picker.dataset.exclude ?? "";
  const shown = foldersByName("").filter((name) => name.toLowerCase().includes(query.toLowerCase())
    && !(exclude && (name === exclude || name.startsWith(`${exclude}/`))));
  picker.querySelector(".picker-list").innerHTML = (query && !app.folders.includes(query)
    && !(exclude && (query === exclude || query.startsWith(`${exclude}/`)))
    ? `<button type="button" class="picker-item" role="option" data-folder="${escapeHtml(query)}" aria-selected="${chosen === query}">New folder: ${escapeHtml(query)}</button>` : "")
    + shown.map((name) => `<button type="button" class="picker-item" role="option" data-folder="${escapeHtml(name)}" aria-selected="${chosen === name}"`
      + ` style="--depth:${query ? 0 : name.split("/").length - 1}">${escapeHtml(query ? name : name.split("/").pop())}</button>`).join("")
    + '<hr class="picker-rule">'
    + `<button type="button" class="picker-item" role="option" data-folder="" aria-selected="${chosen === ""}">No folder</button>`;
}

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  const slug = target.dataset.slug ?? target.closest(".card")?.dataset.slug ?? app.menuSlug;
  if (action === "menu") return openActions(slug);
  if (action === "folder-menu") return openFolderActions(target.dataset.path);
  document.querySelector("#actions").close();
  document.querySelector("#folder-actions").close();
  document.querySelector("#version-sheet").close();
  document.querySelector("#entry-actions").close();
  const meta = app.metas.get(slug)?.meta;
  if (action === "open") location.hash = `#/a/${slug}`;
  else if (action === "versions") openVersions(slug);
  else if (action === "version") chooseVersion(slug, target.dataset.version);
  else if (action === "edit") openEditor(slug);
  else if (action === "pin") organise(slug, {pinned: !meta.pinned});
  else if (action === "archive") organise(slug, {archived: !meta.archived});
  else if (action === "delete") {
    document.querySelector("#artifact-delete h2").textContent = `Delete ${meta.title}?`;
    document.querySelector("#artifact-delete").showModal();
  }
  else if (action === "keep" && app.kept.has(slug)) clearOffline([slug]);
  else if (action === "keep") keepOffline(slug, true).catch((error) => showToast(`Download stopped: ${error.message}`));
  else if (action === "copy-slug") navigator.clipboard.writeText(slug).then(() => showToast("Slug copied."));
  else if (action === "copy-update") navigator.clipboard.writeText(meta.source.update).then(() => showToast("Update command copied."));
  else if (action === "comments") setCommenting(!app.commenting);
  else if (action === "comment-list") {
    app.listOpen = !app.listOpen;
    renderComments();
  }
  else if (action === "comment-show") {
    // a comment chosen in the list: its element shown in the page, the comment in the comment box
    if (app.thread !== target.dataset.thread) stopEditingEntry();
    app.thread = target.dataset.thread;
    app.picked = null;
    document.querySelector("#frame").contentWindow.postMessage({hub: 1, event: "comment-focus", id: app.thread}, location.origin);
    if (matchMedia("(max-width: 760px)").matches) app.listOpen = false; // on a phone the list covers the page
    renderComments();
  }
  else if (action === "comment-wider") {
    document.querySelector("#frame").contentWindow.postMessage({hub: 1, event: "comment-pick", action: "wider"}, location.origin);
  }
  else if (action === "comment-close") closeCommentBox();
  else if (action === "entry-menu") openEntryMenu(target.closest(".entry").dataset.entry);
  else if (action === "entry-edit") editEntry(app.menuEntry);
  else if (action === "entry-delete") {
    // what goes, and what stays, said before anything happens
    const entries = app.notes.threads.get(app.thread).entries;
    const replies = entries[0].id === app.menuEntry ? entries.filter((e) => e.id !== app.menuEntry && !e.deleted).length : 0;
    document.querySelector("#entry-delete h2").textContent = entries[0].id === app.menuEntry ? "Delete this comment?" : "Delete this reply?";
    document.querySelector("#entry-delete-note").textContent = replies
      ? `${replies === 1 ? "Its reply stays" : `Its ${replies} replies stay`}, and the comment shows as Deleted.` : "";
    document.querySelector("#entry-delete").showModal();
  }
  else if (action === "entry-edit-cancel") {
    stopEditingEntry();
    renderComments();
  }
  else if (action === "comment-status") {
    const status = app.notes.threads.get(app.thread).status === "resolved" ? "open" : "resolved";
    saveThread(app.viewing.slug, {id: app.thread, status}, `Comment ${app.viewing.slug}: ${status === "open" ? "reopen" : "resolve"} ${app.thread}`);
  }
  else if (action === "ink-open") {
    // the pen card over the whole screen, for the comment or the reply of the comment box, what it is on named at its top
    const dialog = document.querySelector("#ink");
    dialog.querySelector(".comment-target").textContent = describeTarget(app.picked?.anchor ?? app.notes?.threads.get(app.thread)?.anchor);
    dialog.querySelector("[data-action='ink-send']").textContent = app.picked ? "Comment" : app.editing ? "Save" : "Send";
    dialog.showModal();
    if (!app.ink.editor) {
      // js-draw's editor on the paper, with the pens of the handwriting trial: near black and blue, 2.5 px wide at half
      // pressure (js-draw draws max(pressure, 0.3) times the thickness), or those last left on this device
      const editor = new jsdraw.Editor(dialog.querySelector(".paper"), {wheelEventsEnabled: false, minZoom: 1, maxZoom: 1});
      editor.getRootElement().style.height = "100%";
      // the page stays where it is: no tool pans or zooms it, and what moves it all the same (a selection dragged to an
      // edge, a drawing loaded) is put back at once, the way js-draw keeps its own zoom limits
      for (const tool of editor.toolController.getMatchingTools(jsdraw.PanZoomTool)) tool.setEnabled(false);
      editor.notifier.on(jsdraw.EditorEventType.ViewportChanged, (change) => {
        if (!change.newTransform.eq(jsdraw.Mat33.identity)) editor.viewport.resetTransform(jsdraw.Mat33.identity);
      });
      const [pen, secondPen] = editor.toolController.getMatchingTools(jsdraw.PenTool);
      pen.setColor(jsdraw.Color4.fromHex("#111111"));
      pen.setThickness(5);
      secondPen.setColor(jsdraw.Color4.fromHex("#2563eb"));
      secondPen.setThickness(5);
      // js-draw's toolbar without its hand (panning) and page buttons: undo and redo, the pens and the highlighter, the
      // eraser, selection, text, and images
      const toolbar = editor.addToolbar(false);
      toolbar.addDefaultActionButtons();
      toolbar.addWidgetsForPrimaryTools((tool) => !(tool instanceof jsdraw.PanZoomTool));
      toolbar.addWidget(new jsdraw.InsertImageWidget(editor));
      if (app.ink.tools) toolbar.deserializeState(app.ink.tools);
      editor.notifier.on(jsdraw.EditorEventType.UndoRedoStackUpdated, renderInk);
      Object.assign(app.ink, {editor, toolbar});
      // the drawing of the entry being edited: js-draw's SVG, or the strokes of a drawing made before js-draw, points
      // [x, y, pressure, t] ("ink": near black), each built as js-draw's pen builds one
      const drawing = app.ink.drawing;
      if (drawing?.svg) await editor.loadFromSVG(drawing.svg);
      for (const stroke of drawing?.strokes ?? []) {
        const color = jsdraw.Color4.fromString(stroke.color === "ink" ? "#111111" : stroke.color);
        const [first, ...rest] = stroke.points.map(([x, y, pressure, t]) => ({pos: jsdraw.Vec2.of(x, y), width: Math.max(pressure, 0.3) * 2 * stroke.size, color, time: t}));
        const builder = jsdraw.makeFreehandLineBuilder(first, editor.viewport);
        for (const point of rest) builder.addPoint(point);
        editor.dispatch(jsdraw.EditorImage.addComponent(builder.build()), false);
      }
      // js-draw outlines the part of the page it saves, unless that part follows the drawing: here it follows it, so the
      // page shows no outline (when the drawing is sent, the part saved is set to the whole page)
      editor.dispatch(editor.image.setAutoresizeEnabled(true), false);
    }
    renderInk();
  }
  else if (action === "ink-paper") {
    app.ink.paper = target.dataset.paper;
    keepInkSettings();
    renderInk();
  }
  else if (action === "ink-close") document.querySelector("#ink").close();
  else if (action === "ink-send") {
    document.querySelector("#ink").close();
    document.querySelector(app.picked ? "#comment-new" : "#comment-reply").requestSubmit();
  }
  else if (action === "theme") {
    app.theme = currentTheme() === "dark" ? "light" : "dark";
    await write("settings", "theme", app.theme);
    applyTheme();
    renderGallery();
  }
  else if (action === "keep-folder") {
    const route = parseRoute();
    for (const m of [...app.metas.values()].map((r) => r.meta).filter((m) => !m.archived && (m.folder === route.value || m.folder?.startsWith(`${route.value}/`)))) {
      await keepOffline(m.slug, true).catch((error) => showToast(`Download stopped: ${error.message}`));
    }
  }
  else if (action === "clear-folder") {
    const route = parseRoute();
    clearOffline([...app.metas.values()].map((r) => r.meta)
      .filter((m) => m.folder === route.value || m.folder?.startsWith(`${route.value}/`)).map((m) => m.slug));
  }
  else if (action === "clear-offline") clearOffline([slug]);
  else if (action === "clear-group") {
    clearOffline([...app.metas.values()].map((r) => r.meta)
      .filter((m) => (m.folder ?? "").split("/")[0] === target.dataset.folder).map((m) => m.slug));
  }
  else if (action === "clear-older") {
    // the files of no dashboard's latest version, nor of a version kept offline
    const current = new Set();
    for (const [other, record] of app.metas) {
      for (const tree of new Set([record.tree, app.kept.get(other)?.tree].filter(Boolean))) {
        for (const file of Object.values((await read("manifests", tree))?.files ?? {})) current.add(file.sha);
      }
    }
    const cache = await caches.open(BLOB_CACHE);
    for (const request of await cache.keys()) if (!current.has(request.url.slice(BLOB_KEY.length))) await cache.delete(request);
    renderGallery();
    refreshUsage();
  }
  else if (action === "clear-all") {
    await caches.delete(BLOB_CACHE);
    await clear("kept");
    app.kept.clear();
    showToast("Downloaded files removed from this device.");
    renderGallery();
    refreshUsage();
  }
  else if (action === "add-separator") editSeparator(null, "");
  else if (action === "separator") openItemMenu(target.closest("[data-key]"));
  else if (action === "folder-edit") {
    const form = document.querySelector("#folder-form");
    const picker = form.querySelector(".folder-picker");
    form.label.value = app.menuFolder.split("/").pop();
    form.parent.value = parentFolder(app.menuFolder);
    picker.dataset.exclude = app.menuFolder;
    picker.querySelector(".picker-query").value = "";
    renderFolderPicker(picker);
    document.querySelector("#folder-error").textContent = "";
    document.querySelector("#folder-edit").showModal();
  }
  else if (action === "folder-delete") {
    // what moves up a level, said before anything happens
    const dashboards = [...app.metas.values()].filter((r) => r.meta.folder === app.menuFolder).length;
    const folders = app.folders.filter((name) => parentFolder(name) === app.menuFolder).length;
    const moving = [dashboards ? `${dashboards} dashboard${dashboards > 1 ? "s" : ""}` : "",
                    folders ? `${folders} folder${folders > 1 ? "s" : ""}` : ""].filter(Boolean).join(" and ");
    const note = document.querySelector("#folder-delete-note");
    note.textContent = moving ? `Its ${moving} will move up to ${parentFolder(app.menuFolder) || "Home"}.` : "It is empty.";
    note.classList.toggle("warning", Boolean(moving));
    document.querySelector("#folder-delete h2").textContent = `Delete the folder ${app.menuFolder}?`;
    document.querySelector("#folder-delete").showModal();
  }
});

document.querySelector("#edit-form").addEventListener("submit", (event) => {
  const form = event.target;
  if (event.submitter?.value !== "save") return;
  organise(app.menuSlug, {title: form.title.value.trim() || app.metas.get(app.menuSlug).meta.title,
                          folder: form.folder.value.trim().replace(/^\/+|\/+$/g, ""),
                          tags: [...new Set(form.tags.value.split(",").map((t) => t.trim()).filter(Boolean))].sort(),
                          description: form.description.value.trim()});
});

document.querySelector("#settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  saveSettings(event.target);
});

document.querySelector("#connector-hf").addEventListener("submit", (event) => {
  event.preventDefault();
  saveConnectors([...app.connectors.filter((connector) => connector.name !== "Hugging Face"),
                  {name: "Hugging Face", url: "https://huggingface.co/mcp", headers: {Authorization: `Bearer ${event.target.token.value.trim()}`}}]);
});

// Google Calendar: Google's MCP server takes a Google sign-in (OAuth 2.0) with a client of the user's own Google Cloud
// project (developers.google.com/workspace/calendar/api/guides/configure-mcp-server). The app sends the browser to
// Google's consent page with a PKCE challenge (RFC 7636), and Google sends it back to the app's address with a code,
// which the app exchanges at startup (below) for an access token and, with access_type=offline, a refresh token.
document.querySelector("#connector-google").addEventListener("submit", async (event) => {
  event.preventDefault();
  const clientId = event.target.client.value.trim();
  const verifier = base64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const challenge = base64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // the connector joins the list once Google has answered. Kept here, it lets the app's policy reach the token
  // endpoint when Google sends the browser back (sw.js).
  const signIn = {state: crypto.randomUUID(), verifier, redirect: location.origin + location.pathname,
    connector: {name: "Google Calendar", url: "https://calendarmcp.googleapis.com/mcp/v1", headers: {},
                oauth: {tokenUrl: "https://oauth2.googleapis.com/token", clientId, clientSecret: event.target.secret.value.trim()}}};
  await write("settings", "sign-in", signIn);
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: clientId, redirect_uri: signIn.redirect, response_type: "code", state: signIn.state,
    scope: ["calendar.calendarlist.readonly", "calendar.events.freebusy", "calendar.events.readonly", "calendar.events"]
      .map((scope) => `https://www.googleapis.com/auth/${scope}`).join(" "),
    code_challenge: challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent"})}`);
});

// Notion: its MCP server takes a Notion sign-in (OAuth 2.1) with a client that the app registers there first, by
// dynamic client registration (RFC 7591), as the MCP specification asks of a client that has none
// (modelcontextprotocol.io/specification/2025-06-18/basic/authorization). The rest is as for Google, with the address
// of the server as resource in every request for a token (RFC 8707), and the scope named in its 401 answers.
document.querySelector("#connector-notion").addEventListener("submit", async (event) => {
  event.preventDefault();
  const redirect = location.origin + location.pathname;
  let client;
  try {
    const response = await fetch("https://mcp.notion.com/register", {method: "POST", cache: "no-store", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({client_name: "Dashboard", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"],
                            response_types: ["code"], token_endpoint_auth_method: "none"})});
    client = await response.json();
    if (!response.ok) throw new Error(client.error_description ?? client.error ?? `the registration answered ${response.status}`);
  } catch (error) {
    document.querySelector("#connector-result").textContent = `Notion is not connected: ${error.message}.`;
    return;
  }
  const verifier = base64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const challenge = base64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const signIn = {state: crypto.randomUUID(), verifier, redirect,
    connector: {name: "Notion", url: "https://mcp.notion.com/mcp", headers: {},
                oauth: {tokenUrl: "https://mcp.notion.com/token", clientId: client.client_id, resource: "https://mcp.notion.com/mcp"}}};
  await write("settings", "sign-in", signIn);
  location.assign(`https://mcp.notion.com/authorize?${new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirect, response_type: "code", state: signIn.state, scope: "default",
    resource: signIn.connector.oauth.resource, code_challenge: challenge, code_challenge_method: "S256"})}`);
});

// Servers listed in the JSON of other apps: {"mcpServers": {name: {url, headers}}}, VS Code's {"servers": {...}}, or
// the list alone. A browser reaches a server by its address only: a server started by a command cannot run here.
document.querySelector("#connector-json").addEventListener("submit", (event) => {
  event.preventDefault();
  const result = document.querySelector("#connector-result");
  let listed;
  try {
    const parsed = JSON.parse(event.target.json.value);
    listed = parsed?.mcpServers ?? parsed?.servers ?? parsed;
  } catch (error) {
    result.textContent = `This is not JSON: ${error.message}`;
    return;
  }
  const added = Object.entries(listed && typeof listed === "object" ? listed : {}).map(([name, server]) => ({
    name: name.trim(), url: String(server?.url ?? server?.serverUrl ?? ""),
    headers: Object.fromEntries(Object.entries(server?.headers ?? {}).map(([header, value]) => [header, String(value)])),
  }));
  const refused = added.filter((server) => !server.name || !URL.canParse(server.url) || new URL(server.url).protocol !== "https:");
  if (!added.length) {
    result.textContent = "The JSON lists no server.";
    return;
  }
  if (refused.length) {
    result.textContent = `Nothing was added: ${refused.map((server) => server.name || "a server without a name").join(", ")} `
      + `${refused.length > 1 ? "have" : "has"} no https:// address. A server started by a command cannot run in a browser.`;
    return;
  }
  saveConnectors([...app.connectors.filter((connector) => !added.some((server) => server.name === connector.name)), ...added]);
});

document.querySelector("#connector-list").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-connector]");
  if (button) saveConnectors(app.connectors.filter((connector) => connector.name !== button.dataset.connector));
});

document.querySelector("#folder-form").addEventListener("submit", (event) => {
  if (event.submitter?.value !== "save") return;
  const form = event.target;
  const name = form.label.value.trim();
  const target = [form.parent.value, name].filter(Boolean).join("/");
  const error = !name || name.includes("/") ? "Give the folder a name, without '/'."
    : target !== app.menuFolder && app.folders.includes(target) ? `There is already a folder ${target}.` : "";
  if (error) {
    event.preventDefault(); // the dialog stays open
    document.querySelector("#folder-error").textContent = error;
  }
  else if (target !== app.menuFolder) relocateFolder(app.menuFolder, target);
});

document.querySelector("#folder-delete-form").addEventListener("submit", (event) => {
  if (event.submitter?.value === "delete") relocateFolder(app.menuFolder, parentFolder(app.menuFolder));
});

// Delete, in a dashboard's menu: one commit that takes the dashboard's folder out of the repository, with its files,
// page data and comments. A tree made without base_tree holds only the entries given (docs.github.com/rest/git/trees).
document.querySelector("#artifact-delete-form").addEventListener("submit", async (event) => {
  if (event.submitter?.value !== "delete") return;
  const slug = app.menuSlug;
  const title = app.metas.get(slug)?.meta.title ?? slug;
  if (!navigator.onLine) {
    showToast("Deleting needs a connection.");
    return;
  }
  try {
    // the writes still waiting for this dashboard would bring its files back
    for (const [path] of await entries("outbox", `artifacts/${slug}/`)) await remove("outbox", path);
    const head = (await (await github(app.settings, `branches/${encodeURIComponent(app.settings.branch)}`)).json()).commit;
    const root = await (await github(app.settings, `git/trees/${head.commit.tree.sha}`)).json();
    const folder = root.tree.find((entry) => entry.path === "artifacts");
    const others = (await (await github(app.settings, `git/trees/${folder.sha}`)).json()).tree
      .filter((entry) => entry.path !== slug).map(({path, mode, type, sha}) => ({path, mode, type, sha}));
    // the artifacts folder without this dashboard, or no artifacts folder when it held only this one
    const artifacts = others.length
      ? (await (await github(app.settings, "git/trees", {method: "POST", body: {tree: others}})).json()).sha : null;
    const tree = (await (await github(app.settings, "git/trees", {method: "POST", body: {tree: root.tree
      .filter((entry) => entry.path !== "artifacts" || artifacts)
      .map(({path, mode, type, sha}) => ({path, mode, type, sha: path === "artifacts" ? artifacts : sha}))}})).json()).sha;
    const commit = await (await github(app.settings, "git/commits", {method: "POST",
      body: {message: `Delete ${slug}`, tree, parents: [head.sha]}})).json();
    // without force, GitHub refuses the update when something was published in the meantime, instead of dropping it
    await github(app.settings, `git/refs/heads/${encodePath(app.settings.branch)}`, {method: "PATCH", body: {sha: commit.sha, force: false}});
  } catch (error) {
    showToast(`Not deleted: ${error.message}`);
    return;
  }
  if (app.kept.has(slug)) await clearOffline([slug]);
  for (const [key] of await entries("docs", `${slug}/`)) await remove("docs", key);
  app.metas.delete(slug);
  await remove("meta", slug);
  if (app.viewing?.slug === slug) location.hash = "#/";
  renderGallery();
  showToast(`Deleted ${title}.`);
  await refresh();
});

document.querySelector("#separator-form").addEventListener("submit", (event) => {
  const choice = event.submitter?.value;
  const block = document.querySelector("#gallery .arranged");
  if ((choice !== "save" && choice !== "delete") || !block) return;
  const id = app.separatorEdit.id;
  const label = event.target.label.value.trim();
  const items = blockItems(block);
  saveLayout(block, id === null ? [...items, {separator: label, id: crypto.randomUUID().slice(0, 8)}]
    : choice === "delete" ? items.filter((item) => item?.id !== id)
    : items.map((item) => item?.id === id ? {...item, separator: label} : item));
});

document.querySelector("#forget").addEventListener("click", async () => {
  await remove("settings", "settings");
  await remove("settings", "connectors");
  await remove("settings", "sign-in");
  for (const store of ["state", "meta", "manifests", "docs", "outbox", "kept"]) await clear(store);
  await caches.delete(BLOB_CACHE);
  Object.assign(app, {settings: null, connectors: [], tree: null, error: null, syncedAt: null});
  app.metas.clear();
  app.kept.clear();
  renderSettings();
  renderStatus();
  showToast("The tokens and every downloaded file were removed from this device.");
});

// A comment or a reply: its typed text, its drawing from the pen card, or both. The comment box is emptied before the
// drawing's PNG is made, so a second tap sends nothing twice.
document.querySelector("#comment-new").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const viewing = app.viewing;
  const text = form.text.value.trim();
  if (!viewing || !app.picked || (!text && !inkComponents().length)) return;
  const at = new Date().toISOString();
  const entry = newEntry(text);
  const thread = {id: `${at.replace(/[-:]/g, "").slice(0, 15)}-${crypto.randomUUID().slice(0, 6)}`, status: "open", created: at,
                  anchor: {type: "CssSelector", ...app.picked.anchor, path: viewing.page ?? viewing.path, tree: viewing.tree},
                  entries: [entry]};
  const size = app.ink.editor?.viewport.getScreenRectSize();
  app.ink.editor?.dispatch(app.ink.editor.setImportExportRect(new jsdraw.Rect2(0, 0, size.x, size.y)), false); // js-draw's SVG shows the whole page
  const drawing = inkComponents().length ? {components: inkComponents(), svg: app.ink.editor.toSVG().outerHTML, paper: app.ink.paper, width: size.x, height: size.y} : null;
  form.reset();
  closeCommentBox();
  if (drawing) entry.ink = await saveInk(viewing.slug, thread.id, entry.id, drawing);
  saveThread(viewing.slug, thread, `Comment ${viewing.slug}: ${text ? text.split("\n")[0].slice(0, 60) : "handwritten note"}`);
});

// A reply, or the entry edited in the reply box: its new text, and its drawing when it changed, written again under the
// same names (the transcript an agent made of it then goes), or its files deleted when it was all erased
document.querySelector("#comment-reply").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const viewing = app.viewing;
  const thread = app.thread;
  const text = form.text.value.trim();
  if (!viewing || !thread || (!text && !inkComponents().length)) return;
  const editing = app.editing;
  const old = editing ? app.notes.threads.get(thread).entries.find((e) => e.id === editing.entry) : null;
  const entry = old ? {...old, text, edited: new Date().toISOString()} : newEntry(text);
  const size = app.ink.editor?.viewport.getScreenRectSize();
  app.ink.editor?.dispatch(app.ink.editor.setImportExportRect(new jsdraw.Rect2(0, 0, size.x, size.y)), false); // js-draw's SVG shows the whole page
  const drawing = inkComponents().length ? {components: inkComponents(), svg: app.ink.editor.toSVG().outerHTML, paper: app.ink.paper, width: size.x, height: size.y} : null;
  const redrawn = !old || app.ink.editor?.history.undoStackSize > 0;
  const message = `Comment ${viewing.slug}: ${old ? `edit ${entry.id}` : `reply to ${thread}`}`;
  app.editing = null;
  form.reset();
  resetInk();
  if (old && redrawn) {
    delete entry.transcript;
    delete entry.ink;
    if (old.ink) app.inkSources.delete(`artifacts/${viewing.slug}/${old.ink.png}`);
    if (old.ink && !drawing) for (const file of [old.ink.png, old.ink.strokes]) await write("outbox", `artifacts/${viewing.slug}/${file}`, {content: null, message});
  }
  if (drawing && redrawn) entry.ink = await saveInk(viewing.slug, thread, entry.id, drawing);
  saveThread(viewing.slug, {id: thread, entries: [entry]}, message);
});

document.querySelector("#entry-delete-form").addEventListener("submit", (event) => {
  if (event.submitter?.value === "delete") deleteEntry(app.menuEntry);
});

// A comment or a reply held 450 ms by a finger or a pen opens its menu when it lifts, as the gallery's cards do (the click
// that follows opens nothing); one that moves first scrolls the comment box. A right-click opens it at once, and the
// browser's own menu stays closed.
const entriesBox = document.querySelector("#comment-thread .entries");
entriesBox.addEventListener("pointerdown", (event) => {
  const entry = event.target.closest(".entry");
  if (!entry || event.pointerType === "mouse" || event.target.closest("button")) return;
  app.entryPress = {entry: entry.dataset.entry, pointerId: event.pointerId, x: event.clientX, y: event.clientY, held: false,
                    timer: setTimeout(() => {
                      app.entryPress.held = true;
                      navigator.vibrate?.(15);
                    }, 450)};
});
for (const type of ["pointermove", "pointerup", "pointercancel"]) {
  entriesBox.addEventListener(type, (event) => {
    const press = app.entryPress;
    if (event.pointerId !== press?.pointerId) return;
    if (type === "pointermove" && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 10) return;
    clearTimeout(press.timer);
    app.entryPress = null;
    if (type === "pointerup" && press.held) {
      app.drag.droppedAt = performance.now();
      openEntryMenu(press.entry);
    }
  });
}
entriesBox.addEventListener("contextmenu", (event) => {
  const entry = event.target.closest(".entry");
  if (!entry) return;
  event.preventDefault();
  if (!app.entryPress) openEntryMenu(entry.dataset.entry); // a right-click; a long press opens the menu when it lifts
});

// The pen card's page, under js-draw's toolbar: once a pen has been seen on or above it (an S Pen hovering counts),
// touches are the hand resting on the screen and do not reach js-draw (palm rejection); until then a finger writes.
// js-draw's pen drops a stroke that a hand began when the pen comes down. Pointer events:
// developer.mozilla.org/docs/Web/API/Pointer_events
for (const type of ["pointerover", "pointerdown", "pointermove", "pointerup", "pointercancel"]) {
  document.querySelector("#ink .paper").addEventListener(type, (event) => {
    if (!event.target.closest(".imageEditorRenderArea")) return; // js-draw's toolbar takes every touch
    if (event.pointerType === "pen") app.ink.penSeen = true;
    if (event.pointerType === "touch" && app.ink.penSeen) event.stopPropagation(); // before js-draw's own listeners, on the page below this one
  }, {capture: true});
}
// closed by Close, Escape or the back gesture: the drawing waits in the comment box, its pen button pressed. js-draw's
// pens, as they were left, stay for the next drawing.
document.querySelector("#ink").addEventListener("close", () => {
  if (app.ink.toolbar) {
    app.ink.tools = app.ink.toolbar.serializeState();
    keepInkSettings();
  }
  renderInk();
});

// Escape closes the comment box, and a second Escape leaves comment mode
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !app.commenting || document.querySelector("dialog[open]")) return;
  if (app.picked || app.thread) closeCommentBox();
  else setCommenting(false);
});

document.querySelector("#squash-open").addEventListener("click", () => document.querySelector("#squash").showModal());

// Squash all commits: the branch becomes one commit, without parents, that holds the files as they are now
// (docs.github.com/rest/git/commits#create-a-commit, docs.github.com/rest/git/refs#update-a-reference)
document.querySelector("#squash-form").addEventListener("submit", async (event) => {
  if (event.submitter?.value !== "squash") return;
  const result = document.querySelector("#squash-result");
  result.textContent = "Squashing…";
  try {
    await flushOutbox();
    if ((await entries("outbox")).length) throw new Error("some changes made on this device are not sent yet; try again once they are");
    const branch = `branches/${encodeURIComponent(app.settings?.branch)}`;
    const head = (await (await github(app.settings, branch)).json()).commit;
    const root = await (await github(app.settings, "git/commits", {method: "POST",
      body: {message: "Squash all commits", tree: head.commit.tree.sha, parents: []}})).json();
    // something published in the meantime stops the squash, instead of being dropped by it
    if ((await (await github(app.settings, branch)).json()).commit.sha !== head.sha) throw new Error("something was published in the meantime; try again");
    await github(app.settings, `git/refs/heads/${encodePath(app.settings.branch)}`, {method: "PATCH", body: {sha: root.sha, force: true}});
    result.textContent = "Done: the history is one commit.";
  } catch (error) {
    result.textContent = `Not squashed: ${error.message}`;
  }
});

document.querySelector("#keep").addEventListener("click", () => {
  if (!app.viewing) return;
  if (app.kept.has(app.viewing.slug)) clearOffline([app.viewing.slug]);
  else keepOffline(app.viewing.slug, true).catch((error) => showToast(`Download stopped: ${error.message}`));
});
document.querySelector("#fullscreen").addEventListener("click", () => document.querySelector("#frame").requestFullscreen?.());
document.querySelector("#search").addEventListener("input", renderGallery);
document.addEventListener("input", (event) => {
  if (event.target.matches(".picker-query")) renderFolderPicker(event.target.closest(".folder-picker"));
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || !event.target.matches(".picker-query")) return;
  event.preventDefault(); // Enter takes the first folder of the menu, instead of saving
  event.target.closest(".folder-picker").querySelector(".picker-item")?.click();
});
document.addEventListener("click", (event) => {
  const choice = event.target.closest(".picker-item");
  if (!choice) return;
  const picker = choice.closest(".folder-picker");
  picker.querySelector('input[type="hidden"]').value = choice.dataset.folder;
  renderFolderPicker(picker);
});
document.querySelector("#menu").addEventListener("click", () => document.body.classList.toggle("nav-open"));
document.querySelector("#scrim").addEventListener("click", () => document.body.classList.remove("nav-open"));
document.querySelector("#sidebar").addEventListener("click", (event) => {
  if (event.target.closest("a")) document.body.classList.remove("nav-open");
});
document.querySelector("#folder-filter").addEventListener("input", renderFolderNav);
document.querySelector("#folder-filter").addEventListener("keydown", (event) => {
  if (event.key === "Enter") document.querySelector("#nav-folders a")?.click(); // Enter opens the first folder found
});
document.querySelector("#gallery").addEventListener("error", (event) => {
  const image = event.target.closest(".thumb img, .layer img");
  if (image) image.replaceWith(document.createRange().createContextualFragment(titleCard(app.metas.get(image.closest("[data-slug]").dataset.slug).meta)));
}, true);

// ---- arranging the main page ------------------------------------------------------------------------------------

// the items of the arranged block as they are on the screen, in the form that hub.json's layout keeps them
function blockItems(block) {
  return [...block.querySelectorAll(":scope > [data-key]")].map((element) => element.dataset.key.startsWith("s:")
    ? {separator: element.textContent, id: element.dataset.key.slice(2)} : element.dataset.key);
}

// hub.json changed on this device: kept here at once, and sent with the other writes
async function saveHub(changes) {
  app.hub = {...app.hub, ...changes};
  await write("state", "hub", app.hub);
  const queued = await read("outbox", "hub.json");
  await write("outbox", "hub.json", {patch: {...queued?.patch, ...changes}, message: "Organise the gallery"});
  renderGallery();
  renderStatus();
  flushSoon();
}

// Keep the block's new order in hub.json's layout, as one list
function saveLayout(block, items) {
  return saveHub({layout: {...app.hub.layout, [block.dataset.container]: {items}}});
}

// the menu of what a long press or a right-click is on: a folder, a dashboard or a separator
function openItemMenu(item) {
  if (item.classList.contains("folder-tile")) openFolderActions(item.dataset.folder);
  else if (item.classList.contains("card")) openActions(item.dataset.slug);
  else {
    const separator = blockItems(item.parentElement).find((other) => other?.id === item.dataset.key.slice(2));
    editSeparator(separator.id, separator.separator);
  }
}

function editSeparator(id, label) {
  app.separatorEdit = {id};
  const dialog = document.querySelector("#separator");
  dialog.querySelector("form").label.value = label;
  dialog.querySelector('button[value="delete"]').hidden = id === null;
  dialog.showModal();
}

// A mouse drags a folder, a dashboard or a separator once it moves, and a right-click opens its menu. A finger or a
// pen lifts it with a long press: let go and its menu opens, move and it is dragged; a swipe still scrolls the page.
// A dashboard dropped on the middle half of a folder, or on a folder of the path above, moves into it. Dropped on
// the left or right quarter of a folder, it takes a place beside it. Search results and the other lists are not
// arranged: there a long press only opens the menu.
document.querySelector("#gallery").addEventListener("pointerdown", (event) => {
  const item = event.target.closest(".arranged > [data-key], .grid > .card");
  if (!item || event.button !== 0 || event.target.closest(".more")) return;
  const [x, y, mouse] = [event.clientX, event.clientY, event.pointerType === "mouse"];
  app.drag.press = {item, mouse, x, y, pointerId: event.pointerId, lifted: false, timer: mouse ? null : setTimeout(() => {
    app.drag.press.lifted = true;
    item.classList.add("lifted");
    navigator.vibrate?.(15);
  }, 450)};
});
window.addEventListener("pointermove", (event) => {
  const press = app.drag.press;
  if (!press || event.pointerId !== press.pointerId) return;
  if (app.drag.active) moveDrag(event.clientX, event.clientY);
  else if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > (press.mouse ? 6 : 10)) {
    if ((press.mouse || press.lifted) && press.item.closest(".arranged")) startDrag(event.clientX, event.clientY);
    else endDrag(false); // a finger that moves before the long press scrolls the page
  }
});
window.addEventListener("pointerup", (event) => {
  const press = app.drag.press;
  if (event.pointerId !== press?.pointerId) return;
  const menu = press.lifted && !app.drag.active;
  endDrag(true);
  if (menu) {
    app.drag.droppedAt = performance.now(); // the click that may follow the long press opens nothing
    openItemMenu(press.item);
  }
});
window.addEventListener("pointercancel", (event) => { if (event.pointerId === app.drag.press?.pointerId) endDrag(false); });
// once lifted or dragged, a finger moves the item instead of scrolling; the browser's own menu stays closed; and the
// click that ends a drag or a long press opens nothing
document.addEventListener("touchmove", (event) => { if (app.drag.active || app.drag.press?.lifted) event.preventDefault(); }, {passive: false});
document.querySelector("#gallery").addEventListener("contextmenu", (event) => {
  const item = event.target.closest(".arranged > [data-key], .grid > .card");
  if (!item && !app.drag.press) return;
  event.preventDefault();
  if (!app.drag.press) openItemMenu(item); // a right-click; a long press opens the menu when the finger lifts
});
document.querySelector("#gallery").addEventListener("dragstart", (event) => event.preventDefault());
document.addEventListener("click", (event) => {
  if (performance.now() - app.drag.droppedAt < 400) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);

function startDrag(x, y) {
  const item = app.drag.press.item;
  clearTimeout(app.drag.press.timer);
  if (!item.isConnected) return endDrag(false); // the gallery was drawn again meanwhile
  const box = item.getBoundingClientRect();
  const ghost = item.cloneNode(true);
  ghost.classList.add("drag-ghost");
  Object.assign(ghost.style, {left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
                              transformOrigin: `${x - box.left}px ${y - box.top}px`});
  document.body.append(ghost);
  item.classList.remove("lifted");
  item.classList.add("drag-source");
  app.drag.active = {item, ghost, block: item.parentElement, dx: x - box.left, dy: y - box.top, x, y, into: null,
                     order: [...item.parentElement.children].map((element) => element.dataset.key).join("\n")};
  scrollWhileDragging();
}

function moveDrag(x, y) {
  const active = app.drag.active;
  Object.assign(active, {x, y});
  active.ghost.style.left = `${x - active.dx}px`;
  active.ghost.style.top = `${y - active.dy}px`;
  const under = document.elementFromPoint(x, y);
  const folder = active.item.dataset.key.startsWith("d:") ? under?.closest("#gallery [data-folder]") ?? null : null;
  const folderBox = folder?.getBoundingClientRect();
  const into = folder && (!folder.classList.contains("folder-tile")
    || Math.abs(x - folderBox.left - folderBox.width / 2) < folderBox.width / 4) ? folder : null;
  if (into !== active.into) {
    active.into?.classList.remove("drop-into");
    into?.classList.add("drop-into");
    active.ghost.classList.toggle("over-folder", Boolean(into));
    active.into = into;
  }
  // over another item of the same block, it takes that item's place
  const target = into ? null : under?.closest("[data-key]");
  if (!target || target === active.item || target.parentElement !== active.block) return;
  const box = target.getBoundingClientRect();
  const after = target.classList.contains("separator") ? y > box.top + box.height / 2 : x > box.left + box.width / 2;
  target[after ? "after" : "before"](active.item);
}

// near the top or the bottom of the screen, the page scrolls under what is dragged
function scrollWhileDragging() {
  const active = app.drag.active;
  if (!active) return;
  const top = document.querySelector(".top").getBoundingClientRect().bottom;
  const step = active.y < top + 60 ? -Math.ceil((top + 60 - active.y) / 6)
    : active.y > innerHeight - 60 ? Math.ceil((active.y - innerHeight + 60) / 6) : 0;
  if (step) {
    scrollBy(0, step);
    moveDrag(active.x, active.y);
  }
  requestAnimationFrame(scrollWhileDragging);
}

function endDrag(drop) {
  const {press, active} = app.drag;
  clearTimeout(press?.timer);
  press?.item.classList.remove("lifted");
  app.drag.press = null;
  app.drag.active = null;
  if (!active) return;
  app.drag.droppedAt = performance.now();
  active.ghost.remove();
  active.item.classList.remove("drag-source");
  active.into?.classList.remove("drop-into");
  const order = [...active.block.children].map((element) => element.dataset.key).join("\n");
  if (drop && active.into) organise(active.item.dataset.key.slice(2), {folder: active.into.dataset.folder});
  else if (drop && order !== active.order) saveLayout(active.block, blockItems(active.block));
  else renderGallery();
}

// ---- routing and start ----------------------------------------------------------------------------------------

function route() {
  const current = parseRoute();
  document.querySelector("#viewer").hidden = current.view !== "artifact";
  document.querySelector("#settings").hidden = current.view !== "settings";
  document.querySelector(".layout").hidden = current.view === "artifact" || current.view === "settings";
  if (current.view !== "artifact" && app.viewing) {
    app.viewing = null;
    document.querySelector("#frame").setAttribute("src", "about:blank");
    Object.assign(app, {notes: null, commenting: false, listOpen: false, picked: null, thread: null});
    document.querySelector("#comment-new").reset();
    document.querySelector("#ink").close();
    resetInk();
    renderComments();
  }
  if (current.view === "artifact") openViewer(current.slug, current.tree, current.path, current.params, false);
  else if (current.view === "settings") renderSettings();
  else {
    app.galleryHash = location.hash || "#/";
    renderGallery();
  }
}

app.settings = (await read("settings", "settings")) ?? null;
app.connectors = (await read("settings", "connectors")) ?? [];
// the end of a sign-in (Google Calendar and Notion, above): the server sends the browser back with state and code, or
// state and error. With the code, the connector joins the list with its tokens, in place of one of the same name.
const signIn = await read("settings", "sign-in");
const signInAnswer = new URLSearchParams(location.search);
if (signIn && signInAnswer.has("state")) {
  history.replaceState(null, "", `${location.pathname}#/settings`);
  await remove("settings", "sign-in");
  const {connector} = signIn;
  let failure = signInAnswer.get("state") !== signIn.state ? "the answer does not match the sign-in" : signInAnswer.get("error");
  if (!failure) {
    try {
      const response = await fetch(connector.oauth.tokenUrl, {method: "POST", cache: "no-store", body: new URLSearchParams({
        grant_type: "authorization_code", code: signInAnswer.get("code"), redirect_uri: signIn.redirect,
        client_id: connector.oauth.clientId, code_verifier: signIn.verifier,
        // Google's client has a secret, and Notion's tokens name their server
        ...(connector.oauth.clientSecret ? {client_secret: connector.oauth.clientSecret} : {}),
        ...(connector.oauth.resource ? {resource: connector.oauth.resource} : {})})});
      const tokens = await response.json();
      if (!response.ok) failure = tokens.error_description ?? tokens.error ?? `the token endpoint answered ${response.status}`;
      else {
        app.connectors = [...app.connectors.filter((candidate) => candidate.name !== connector.name), {...connector,
          headers: {Authorization: `Bearer ${tokens.access_token}`},
          oauth: {...connector.oauth, refreshToken: tokens.refresh_token, expiresAt: Date.now() + tokens.expires_in * 1000}}];
        await write("settings", "connectors", app.connectors);
      }
    } catch (error) {
      failure = error.message;
    }
  }
  document.querySelector("#connector-result").textContent = failure ? `${connector.name} is not connected: ${failure}.` : `${connector.name} is connected.`;
}
// connector results past their lifetime (lib/mcp.js)
for (const [key, stored] of await entries("state", "call:")) if (stored.until < Date.now()) await remove("state", key);
app.theme = (await read("settings", "theme")) ?? null;
Object.assign(app.ink, (await read("settings", "ink")) ?? {});
// without its ETag: the first sync after the app starts reads the whole tree, and repairs a gallery that an
// earlier sync left half read
const storedTree = await read("state", "tree");
app.tree = storedTree ? {...storedTree, etag: null} : null;
app.hub = (await read("state", "hub")) ?? app.hub;
for (const [slug, record] of await entries("meta")) app.metas.set(slug, record);
for (const [slug, record] of await entries("kept")) app.kept.set(slug, record);
applyTheme();
darkQuery.addEventListener("change", applyTheme);

await navigator.serviceWorker.register("sw.js", {type: "module"});
await navigator.serviceWorker.ready;
if (!navigator.serviceWorker.controller) {
  await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, {once: true}));
}
navigator.serviceWorker.addEventListener("controllerchange", () => showToast("The app was updated.", "Reload", () => location.reload()));

window.addEventListener("hashchange", route);
if (!app.settings && parseRoute().view !== "settings") location.hash = "#/settings";
route();
renderStatus();
refreshUsage();
await refresh();
if (parseRoute().view === "artifact" && !app.viewing?.tree) route();
setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 60000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
window.addEventListener("online", () => { renderStatus(); refresh(); });
window.addEventListener("offline", renderStatus);
