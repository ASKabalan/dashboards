// The hub app's service worker. It keeps the app itself offline, and serves the files of artifacts under
// view/<slug>/<tree>/<path>: from the device when it has them, otherwise from GitHub, keeping a copy.
// <tree> is the git id of the artifact's folder, so a URL always shows the same files, except under assets/:
// files written after publishing (traces, plots), served from the newest copy the app has listed.
import {read, write} from "./lib/store.js";
import {blob, encodePath, github} from "./lib/github.js";

const BUILD = "__BUILD__"; // replaced by the commit id when the site is deployed
const SHELL_CACHE = `hub-shell-${BUILD}`;
const SHELL_FILES = ["./", "index.html", "app.css", "app.js", "lib/store.js", "lib/github.js", "lib/mcp.js", "lib/js-draw.js", "manifest.webmanifest",
                     "runtime/hub.js", "runtime/tokens.css", "runtime/dash.js", "runtime/d3.min.js",
                     "icons/icon.svg", "icons/icon-192.png", "icons/huggingface.svg", "icons/google-calendar.svg", "icons/notion.svg",
                     "icons/icon-512.png", "icons/icon-maskable-512.png"];
const TYPES = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json",
  md: "text/markdown; charset=utf-8", txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", ico: "image/x-icon", pdf: "application/pdf", mp4: "video/mp4",
  webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", wasm: "application/wasm",
  xml: "application/xml", tex: "text/plain; charset=utf-8", py: "text/plain; charset=utf-8",
};
// pages may load their own files and run inline scripts, but reach no other site, and only the app may frame them
const PAGE_POLICY = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self' data: blob:; "
  + "frame-ancestors 'self'; base-uri 'self'; form-action 'self'";

self.addEventListener("install", (event) => {
  // from the site itself, not from the browser's cache, where GitHub Pages lets a file stay 10 minutes (max-age=600):
  // an update within those minutes would otherwise keep files of the build before
  event.waitUntil(caches.open(SHELL_CACHE)
    .then((cache) => cache.addAll(SHELL_FILES.map((file) => new Request(file, {cache: "reload"}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((n) => n.startsWith("hub-shell-") && n !== SHELL_CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const scope = new URL(self.registration.scope);
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname) || event.request.method !== "GET") return;
  const local = url.pathname.slice(scope.pathname.length);
  if (local.startsWith("view/")) event.respondWith(serveArtifactFile(event.request, local, scope));
  else if (event.request.mode === "navigate" && (local === "" || local === "index.html")) event.respondWith(serveApp(event.request));
  else event.respondWith(caches.match(event.request, {ignoreSearch: true}).then((hit) => hit ?? fetch(event.request)));
});

// The app's page. Its security policy lets it reach GitHub, the address where the app registers itself with Notion
// (app.js) and, once served from here, the addresses of the connectors set in Settings (lib/mcp.js) and of the token
// endpoints of those signed in with OAuth, or being signed in (app.js), and no other site.
async function serveApp(request) {
  const page = (await caches.match(request, {ignoreSearch: true})) ?? (await fetch(request));
  const connectors = (await read("settings", "connectors").catch(() => null)) ?? [];
  const signIn = await read("settings", "sign-in").catch(() => null);
  const origins = [...connectors, signIn?.connector].filter(Boolean).flatMap((connector) => [connector.url, connector.oauth?.tokenUrl])
    .filter((address) => address && URL.canParse(address) && new URL(address).protocol === "https:")
    .map((address) => ` ${new URL(address).origin}`).join("");
  const text = (await page.text()).replace("connect-src 'self' https://api.github.com", `connect-src 'self' https://api.github.com${origins}`);
  return new Response(text, {status: page.status, headers: {"Content-Type": "text/html; charset=utf-8"}});
}

async function serveArtifactFile(request, local, scope) {
  const [, slug, tree, ...rest] = local.split("/");
  const asked = rest.map(decodeURIComponent).join("/");
  const path = asked === "" || asked.endsWith("/") ? `${asked}index.html` : asked;
  try {
    const settings = await read("settings", "settings");
    const theme = await read("settings", "theme");
    let manifest = await read("manifests", tree);
    if (!manifest) {
      const listing = await (await github(settings, `git/trees/${tree}?recursive=1`)).json();
      manifest = {files: Object.fromEntries(listing.tree.filter((e) => e.type === "blob").map((e) => [e.path, {sha: e.sha, size: e.size}]))};
      await write("manifests", tree, manifest);
    }
    const record = path.startsWith("assets/") ? await read("meta", slug) : null;
    const latest = record ? await read("manifests", record.tree) : null;
    const file = latest?.files[path] ?? manifest.files[path];
    if (!file) {
      return new Response(`${path} is not one of this artifact's files.`, {status: 404, headers: {"Content-Type": "text/plain; charset=utf-8"}});
    }
    const extension = path.includes(".") ? path.split(".").pop().toLowerCase() : "";
    const headers = {"Content-Type": TYPES[extension] ?? "application/octet-stream", "Cache-Control": "no-store"};
    const body = await (await blob(settings, file.sha)).arrayBuffer();
    if (extension === "html" || extension === "htm") {
      const meta = manifest.files["artifact.json"]
        ? JSON.parse(await (await blob(settings, manifest.files["artifact.json"].sha)).text()) : {};
      const attributes = {slug, title: meta.title ?? slug, tree, path, theme: theme ?? "auto", shell: scope.href};
      const data = Object.entries(attributes).map(([k, v]) => ` data-${k}="${String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`).join("");
      const tags = `<link rel="stylesheet" href="${scope.href}runtime/tokens.css"><script src="${scope.href}runtime/hub.js"${data}></script>`
        + ((meta.runtime ?? []).includes("dash")
          ? `<script src="${scope.href}runtime/d3.min.js"></script><script src="${scope.href}runtime/dash.js"></script>` : "");
      const text = new TextDecoder().decode(body);
      // after <head>, else after <html>, else after the doctype (a doctype must stay first)
      const anchor = /<head(\s[^>]*)?>/i.exec(text) ?? /<html(\s[^>]*)?>/i.exec(text) ?? /<!doctype[^>]*>/i.exec(text);
      const at = anchor ? anchor.index + anchor[0].length : 0;
      return new Response(text.slice(0, at) + tags + text.slice(at), {headers: {...headers, "Content-Security-Policy": PAGE_POLICY}});
    }
    // video and audio elements ask for byte ranges
    const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get("Range") ?? "");
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, body.byteLength - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), body.byteLength - 1) : body.byteLength - 1;
      return new Response(body.slice(start, end + 1), {status: 206, headers: {...headers, "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${end}/${body.byteLength}`, "Content-Length": String(end - start + 1)}});
    }
    return new Response(body, {headers: {...headers, "Accept-Ranges": "bytes", "Content-Length": String(body.byteLength)}});
  } catch (error) {
    const reason = error.status === 401 ? "The app's token was refused, or it has none: open Settings in the app."
      : error.retryAt ? `GitHub's rate limit is reached until ${error.retryAt.toLocaleTimeString()}.`
      : error.status === undefined ? "This file is not on the device, and GitHub cannot be reached." : error.message;
    return new Response(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width">`
      + `<body style="font:16px/1.5 system-ui;padding:2rem;max-width:36rem"><h1 style="font-size:1.2rem">Cannot show `
      + `${encodePath(path)}</h1><p>${reason.replace(/</g, "&lt;")}</p></body>`,
      {status: error.status ?? 503, headers: {"Content-Type": "text/html; charset=utf-8"}});
  }
}
