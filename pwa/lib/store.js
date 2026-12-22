// IndexedDB stores of the hub app, shared by the app and its service worker.
//   settings   "settings" -> {repo, branch, token, login, name}; "theme" -> "light" or "dark", once chosen
//   state      "tree" -> the repository's file list; "hub" -> hub.json
//   meta       slug -> {meta (artifact.json), sha, tree (the artifact folder's git tree id)}
//   manifests  tree id -> {files: {path: {sha, size}}}, paths relative to the artifact folder
//   docs       "slug/collection/doc" -> {data, sha, pending, savedAt}: page data kept on the device
//   outbox     repository path -> a write waiting to be sent: {content | patch, message, docKey}
//   kept       slug -> {tree, at}: artifacts the user keeps offline

const STORES = ["settings", "state", "meta", "manifests", "docs", "outbox", "kept"];
let opening = null;

export function openDatabase() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("hub", 1);
    request.onupgradeneeded = () => {
      for (const name of STORES) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

export async function read(store, key) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(store).objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function write(store, key, value) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, "readwrite");
    transaction.objectStore(store).put(value, key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function remove(store, key) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, "readwrite");
    transaction.objectStore(store).delete(key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

// [key, value] pairs of a store, in key order; with a prefix, only the keys that start with it.
export async function entries(store, prefix) {
  const database = await openDatabase();
  const range = prefix === undefined ? undefined : IDBKeyRange.bound(prefix, prefix + "\uffff");
  return new Promise((resolve, reject) => {
    const objects = database.transaction(store).objectStore(store);
    const keys = objects.getAllKeys(range);
    const values = objects.getAll(range);
    values.onsuccess = () => resolve(keys.result.map((key, i) => [key, values.result[i]]));
    values.onerror = () => reject(values.error);
  });
}

export async function clear(store) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, "readwrite");
    transaction.objectStore(store).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}
