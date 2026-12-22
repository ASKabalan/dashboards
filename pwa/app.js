// The hub app: the gallery, the viewer, settings, sync with the private repository through the GitHub REST
// API, the outbox for writes made offline, and the bridge that artifact pages talk to (runtime/hub.js).
import {clear, entries, read, remove, write} from "./lib/store.js";
import {BLOB_CACHE, GitHubError, base64, blob, decodeBase64, encodePath, github} from "./lib/github.js";

const ICONS = {
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3l6 6-3 1-4 4 1 5-2 2-4-4-5 5-1-1 5-5-4-4 2-2 5 1 4-4z"/></svg>',
  offline: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  moon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg>',
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3M4.6 4.6l2.1 2.1M17.3 17.3l2.1 2.1M4.6 19.4l2.1-2.1M17.3 6.7l2.1-2.1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
};
const ID = /^[A-Za-z0-9._-]{1,128}$/;
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const relative = new Intl.RelativeTimeFormat(undefined, {numeric: "auto"});

const app = {
  settings: null,          // {repo, branch, token, login, name}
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
    app.hub = JSON.parse(await (await blob(app.settings, byPath.get("hub.json").sha)).text());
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
    for (const [path, item] of await entries("outbox")) {
      const url = `contents/${encodePath(path)}`;
      let current = null;
      try {
        current = await (await github(app.settings, `${url}?ref=${encodeURIComponent(app.settings.branch)}`)).json();
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      const content = item.patch ? (current ? `${JSON.stringify({...JSON.parse(decodeBase64(current.content)), ...item.patch}, null, 2)}\n` : null)
        : item.content;
      let saved = null;
      if (content !== null) {
        saved = await (await github(app.settings, url, {method: "PUT", body: {message: item.message, content: base64(content),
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
  return {view: {"#/pinned": "pinned", "#/archived": "archived", "#/settings": "settings"}[hash] ?? "all"};
}

function titleCard(meta) {
  const hue = [...(meta.folder ?? "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 200);
  return `<div class="title-card" style="--hue:${hue}"><span class="tc-kind">${escapeHtml(meta.kind ?? "page")}</span>`
    + `<span class="tc-title">${escapeHtml(meta.title)}</span><span class="tc-folder">${escapeHtml(meta.folder)}</span></div>`;
}

function whenText(iso) {
  if (!iso) return "";
  const seconds = (new Date(iso) - Date.now()) / 1000;
  for (const [unit, size] of [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]]) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return relative.format(0, "minute");
}

function renderGallery() {
  const route = parseRoute();
  const all = [...app.metas.values()].map((r) => r.meta);
  const words = document.querySelector("#search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter((m) => {
    if (route.view === "archived" ? !m.archived : m.archived) return false;
    if (route.view === "pinned" && !m.pinned) return false;
    if (route.view === "folder" && m.folder !== route.value && !m.folder?.startsWith(`${route.value}/`)) return false;
    if (route.view === "tag" && !m.tags?.includes(route.value)) return false;
    const haystack = [m.slug, m.title, m.description, m.folder, ...(m.tags ?? [])].join(" ").toLowerCase();
    return words.every((w) => haystack.includes(w));
  }).sort((a, b) => (b.pinned === true) - (a.pinned === true) || (b.updated ?? "").localeCompare(a.updated ?? ""));

  const theme = currentTheme();
  const heading = {all: "All artifacts", pinned: "Pinned", archived: "Archived", folder: route.value, tag: `Tag: ${route.value}`}[route.view];
  const cards = shown.map((m) => {
    const record = app.metas.get(m.slug);
    const thumb = m.thumbnail && (theme === "dark" && m.thumbnail.dark ? m.thumbnail.dark : m.thumbnail.light ?? m.thumbnail.dark);
    const picture = thumb ? `<img loading="lazy" alt="" src="view/${m.slug}/${record.tree}/${encodePath(thumb)}">` : titleCard(m);
    return `<article class="card" data-slug="${m.slug}">
      <a class="thumb" href="#/a/${m.slug}">${picture}</a>
      <div class="card-body">
        <a class="card-title" href="#/a/${m.slug}">${escapeHtml(m.title)}</a>
        <div class="card-meta"><span class="kind">${escapeHtml(m.kind ?? "page")}</span>
          <span>${escapeHtml(m.folder)}</span><span>${escapeHtml(whenText(m.updated))}</span>
          ${m.pinned ? `<span class="flag" title="Pinned">${ICONS.pin}</span>` : ""}
          ${app.kept.has(m.slug) ? `<span class="flag" title="Kept offline">${ICONS.offline}</span>` : ""}</div>
      </div>
      <button class="icon more" type="button" data-action="menu" aria-label="Actions for ${escapeHtml(m.title)}">${ICONS.more}</button>
    </article>`;
  }).join("");
  const empty = !app.settings ? '<p class="empty">Open <a href="#/settings">Settings</a> to connect the app to your hub.</p>'
    : all.length === 0 ? '<p class="empty">Nothing published yet. Agents publish with <code>dashboard publish</code>.</p>'
    : '<p class="empty">No artifact matches.</p>';
  const keepFolder = route.view === "folder" && shown.length ? '<button type="button" data-action="keep-folder">Keep this folder offline</button>' : "";
  document.querySelector("#gallery").innerHTML = `<div class="gallery-head"><h1>${escapeHtml(heading)}</h1>${keepFolder}</div>`
    + (shown.length ? `<div class="grid">${cards}</div>` : empty);

  // the sidebar: views, the folder tree with counts, the tags
  const live = all.filter((m) => !m.archived);
  const folderNames = new Set([...(app.hub.folders ?? []), ...live.map((m) => m.folder)].filter(Boolean));
  for (const name of [...folderNames]) name.split("/").forEach((_, i, parts) => folderNames.add(parts.slice(0, i + 1).join("/")));
  const folderItems = [...folderNames].sort().map((name) => {
    const count = live.filter((m) => m.folder === name || m.folder?.startsWith(`${name}/`)).length;
    const depth = name.split("/").length - 1;
    const active = route.view === "folder" && route.value === name ? " active" : "";
    return `<a class="nav-item${active}" style="--depth:${depth}" href="#/f/${encodeURIComponent(name)}">${escapeHtml(name.split("/").pop())}<span>${count}</span></a>`;
  }).join("");
  const tagCounts = new Map();
  for (const m of live) for (const tag of m.tags ?? []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  const tagItems = [...tagCounts].sort().map(([tag, count]) => {
    const active = route.view === "tag" && route.value === tag ? " active" : "";
    return `<a class="tag${active}" href="#/t/${encodeURIComponent(tag)}">${escapeHtml(tag)} <span>${count}</span></a>`;
  }).join("");
  document.querySelector("#sidebar").innerHTML = `<a class="nav-item${route.view === "all" ? " active" : ""}" href="#/">All<span>${live.length}</span></a>`
    + `<a class="nav-item${route.view === "pinned" ? " active" : ""}" href="#/pinned">Pinned<span>${live.filter((m) => m.pinned).length}</span></a>`
    + `<h2>Folders</h2>${folderItems}`
    + (tagItems ? `<h2>Tags</h2><div class="tags">${tagItems}</div>` : "")
    + `<a class="nav-item${route.view === "archived" ? " active" : ""}" href="#/archived">Archived<span>${all.length - live.length}</span></a>`;
  document.querySelector("#folders").innerHTML = [...folderNames].sort().map((n) => `<option value="${escapeHtml(n)}">`).join("");
  document.querySelector(".brand").textContent = app.hub.title ?? "Dashboard";
}

async function renderStatus() {
  const waiting = (await entries("outbox")).length;
  const status = document.querySelector("#status");
  const error = app.error;
  status.className = `status${error ? " bad" : ""}`;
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
  if (!record && !tree) {
    document.querySelector("#viewer-title").textContent = app.tree ? `No artifact named ${slug}` : "Loading…";
    frame.removeAttribute("src");
    return;
  }
  const shownTree = tree ?? record.tree;
  const entry = path || record?.meta.entry || "index.html";
  const before = app.viewing;
  app.viewing = {slug, tree: shownTree, latest: !tree, path: entry, params,
                 subscriptions: before?.slug === slug && before?.tree === shownTree && before?.path === entry && !reload ? before.subscriptions : new Set()};
  // the page reads its params from its own address as it starts (dash.params)
  const query = new URLSearchParams(params ?? {}).toString();
  const source = `view/${slug}/${shownTree}/${encodePath(entry)}${query ? `?${query}` : ""}`;
  if (reload || frame.getAttribute("src") !== source) frame.setAttribute("src", source);
  renderViewerBar();
  if (navigator.onLine) loadVersions();
}

function renderViewerBar() {
  const viewing = app.viewing;
  if (!viewing) return;
  const record = app.metas.get(viewing.slug);
  document.querySelector("#viewer-title").textContent = record?.meta.title ?? viewing.slug;
  const keep = document.querySelector("#keep");
  keep.textContent = app.kept.has(viewing.slug) ? "Kept offline" : "Keep offline";
  keep.disabled = !record;
  const versions = document.querySelector("#versions");
  if (versions.dataset.slug !== viewing.slug) {
    versions.dataset.slug = viewing.slug;
    versions.dataset.loaded = "";
    versions.innerHTML = '<option value="">Latest</option>';
  }
  if (!viewing.latest && ![...versions.options].some((o) => o.dataset.tree === viewing.tree)) {
    versions.insertAdjacentHTML("beforeend", `<option value="tree:${viewing.tree}" data-tree="${viewing.tree}">Older version</option>`);
  }
  versions.value = viewing.latest ? "" : [...versions.options].find((o) => o.dataset.tree === viewing.tree)?.value ?? "";
}

async function loadVersions() {
  const versions = document.querySelector("#versions");
  const slug = app.viewing?.slug;
  if (!slug || versions.dataset.loaded === slug) return;
  versions.dataset.loaded = slug;
  try {
    const commits = await (await github(app.settings, `commits?path=${encodeURIComponent(`artifacts/${slug}`)}&sha=${encodeURIComponent(app.settings.branch)}&per_page=100`)).json();
    const published = commits.filter((c) => /^(Publish|Update) /.test(c.commit.message));
    versions.innerHTML = '<option value="">Latest</option>' + published.slice(1).map((c) => {
      const date = new Date(c.commit.committer.date).toLocaleString([], {dateStyle: "medium", timeStyle: "short"});
      return `<option value="commit:${c.sha}">${escapeHtml(date)}, ${c.commit.message.startsWith("Publish") ? "first published" : "updated"}</option>`;
    }).join("");
    renderViewerBar();
  } catch (error) {
    versions.dataset.loaded = "";
    showToast(`Cannot list the versions: ${error.message}`);
  }
}

async function chooseVersion(value) {
  const slug = app.viewing.slug;
  if (value === "") {
    location.hash = `#/a/${slug}`;
    return;
  }
  if (value.startsWith("tree:")) return;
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
    answer = {ok: false, error: {code: error.code ?? "unavailable", message: error.message}};
  }
  event.source.postMessage({hub: 1, re: event.data.id, ...answer}, location.origin);
});

// ---- settings -----------------------------------------------------------------------------------------------

function renderSettings() {
  const form = document.querySelector("#settings-form");
  form.repo.value = app.settings?.repo ?? "";
  form.branch.value = app.settings?.branch ?? "main";
  form.token.value = "";
  form.token.placeholder = app.settings?.token ? "Saved on this device; type a new one to replace it" : "github_pat_…";
  form.token.required = !app.settings?.token;
  form.name.value = app.settings?.name ?? "";
  navigator.storage?.estimate?.().then(async ({usage, quota}) => {
    const persisted = await navigator.storage.persisted?.();
    document.querySelector("#storage-usage").textContent = `${(usage / 2 ** 20).toFixed(1)} MB used of ${(quota / 2 ** 30).toFixed(1)} GB allowed. `
      + (persisted ? "The browser keeps these files." : "The browser may remove these files when the device runs out of space.");
  });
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
  dialog.querySelector('[data-action="keep"]').textContent = app.kept.has(slug) ? "Download the latest files again" : "Keep offline";
  dialog.querySelector('[data-action="copy-update"]').hidden = !meta.source?.update;
  dialog.showModal();
}

function openEditor(slug) {
  const meta = app.metas.get(slug).meta;
  app.menuSlug = slug;
  const form = document.querySelector("#edit-form");
  form.title.value = meta.title;
  form.folder.value = meta.folder;
  form.tags.value = (meta.tags ?? []).join(", ");
  form.description.value = meta.description ?? "";
  document.querySelector("#edit").showModal();
}

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  const slug = target.closest(".card")?.dataset.slug ?? app.menuSlug;
  if (action === "menu") return openActions(slug);
  document.querySelector("#actions").close();
  const meta = app.metas.get(slug)?.meta;
  if (action === "open") location.hash = `#/a/${slug}`;
  else if (action === "edit") openEditor(slug);
  else if (action === "pin") organise(slug, {pinned: !meta.pinned});
  else if (action === "archive") organise(slug, {archived: !meta.archived});
  else if (action === "keep") keepOffline(slug, true).catch((error) => showToast(`Download stopped: ${error.message}`));
  else if (action === "copy-slug") navigator.clipboard.writeText(slug).then(() => showToast("Slug copied."));
  else if (action === "copy-update") navigator.clipboard.writeText(meta.source.update).then(() => showToast("Update command copied."));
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
});

document.querySelector("#edit-form").addEventListener("submit", (event) => {
  const form = event.target;
  if (event.submitter?.value !== "save") return;
  organise(app.menuSlug, {title: form.title.value.trim() || app.metas.get(app.menuSlug).meta.title,
                          folder: form.folder.value.trim().replace(/^\/+|\/+$/g, "") || "Unsorted",
                          tags: [...new Set(form.tags.value.split(",").map((t) => t.trim()).filter(Boolean))].sort(),
                          description: form.description.value.trim()});
});

document.querySelector("#settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  saveSettings(event.target);
});

document.querySelector("#clear-files").addEventListener("click", async () => {
  await caches.delete(BLOB_CACHE);
  await clear("kept");
  app.kept.clear();
  renderSettings();
  showToast("Downloaded files removed from this device.");
});

document.querySelector("#forget").addEventListener("click", async () => {
  await remove("settings", "settings");
  for (const store of ["state", "meta", "manifests", "docs", "outbox", "kept"]) await clear(store);
  await caches.delete(BLOB_CACHE);
  Object.assign(app, {settings: null, tree: null, error: null, syncedAt: null});
  app.metas.clear();
  app.kept.clear();
  renderSettings();
  renderStatus();
  showToast("The token and every downloaded file were removed from this device.");
});

document.querySelector("#keep").addEventListener("click", () => {
  if (app.viewing) keepOffline(app.viewing.slug, true).catch((error) => showToast(`Download stopped: ${error.message}`));
});
document.querySelector("#versions").addEventListener("change", (event) => chooseVersion(event.target.value));
document.querySelector("#fullscreen").addEventListener("click", () => document.querySelector("#frame").requestFullscreen?.());
document.querySelector("#search").addEventListener("input", renderGallery);
document.querySelector("#menu").addEventListener("click", () => document.body.classList.toggle("nav-open"));
document.querySelector("#sidebar").addEventListener("click", (event) => {
  if (event.target.closest("a")) document.body.classList.remove("nav-open");
});
document.querySelector("#gallery").addEventListener("error", (event) => {
  const image = event.target.closest(".thumb img");
  if (image) image.replaceWith(document.createRange().createContextualFragment(titleCard(app.metas.get(image.closest(".card").dataset.slug).meta)));
}, true);

// ---- routing and start ----------------------------------------------------------------------------------------

function route() {
  const current = parseRoute();
  document.querySelector("#viewer").hidden = current.view !== "artifact";
  document.querySelector("#settings").hidden = current.view !== "settings";
  document.querySelector(".layout").hidden = current.view === "artifact" || current.view === "settings";
  if (current.view !== "artifact" && app.viewing) {
    app.viewing = null;
    document.querySelector("#frame").setAttribute("src", "about:blank");
  }
  if (current.view === "artifact") openViewer(current.slug, current.tree, current.path, current.params, false);
  else if (current.view === "settings") renderSettings();
  else renderGallery();
}

app.settings = (await read("settings", "settings")) ?? null;
app.theme = (await read("settings", "theme")) ?? null;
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
await refresh();
if (parseRoute().view === "artifact" && !app.viewing?.tree) route();
setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 60000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
window.addEventListener("online", () => { renderStatus(); refresh(); });
window.addEventListener("offline", renderStatus);
