// GitHub REST calls of the hub app, shared by the app and its service worker (docs.github.com/rest).
// Files are cached by their git blob id, which changes with their content: a cached copy never goes stale.

export const BLOB_CACHE = "hub-blobs";
export const BLOB_KEY = "https://hub.invalid/blob/"; // followed by the git blob id, a file's key in BLOB_CACHE

export class GitHubError extends Error {
  constructor(status, message, retryAt) {
    super(message);
    this.status = status;
    this.retryAt = retryAt;
    this.code = status === 401 ? "unauthenticated" : status === 403 || status === 429 ? "permission_denied"
      : status === 404 ? "not_found" : "unavailable";
  }
}

// A request to the repository's endpoints, e.g. github(settings, "git/trees/main?recursive=1").
// Returns the Response; a 304 (with etag given) is returned as it is and does not count against the rate limit.
export async function github(settings, path, {method = "GET", body, raw = false, etag} = {}) {
  if (!settings?.token) throw new GitHubError(401, "The app has no token yet: open Settings.");
  const headers = {
    Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
    Authorization: `Bearer ${settings.token}`,
  };
  if (etag) headers["If-None-Match"] = etag;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`https://api.github.com/repos/${settings.repo}/${path}`, {
    method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.ok || response.status === 304) return response;
  const reset = response.headers.get("X-RateLimit-Reset");
  const limited = response.headers.get("X-RateLimit-Remaining") === "0" && reset;
  let message = `GitHub answered ${response.status}`;
  try { message = (await response.json()).message || message; } catch { /* the body is not JSON */ }
  throw new GitHubError(response.status, message, limited ? new Date(Number(reset) * 1000) : null);
}

// A file's content by its git blob id, from the device when it was fetched before.
export async function blob(settings, sha) {
  const cache = await caches.open(BLOB_CACHE);
  const key = `${BLOB_KEY}${sha}`;
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = await github(settings, `git/blobs/${sha}`, {raw: true});
  await cache.put(key, response.clone());
  return response;
}

// UTF-8 text, or bytes (a Uint8Array), to base64, and base64 back to text, as the contents API wants it.
export function base64(content) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function decodeBase64(encoded) {
  return new TextDecoder().decode(Uint8Array.from(atob(encoded.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
}

// A repository path for a URL: each segment encoded, the slashes kept.
export function encodePath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}
