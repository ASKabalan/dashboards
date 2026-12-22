// The hub runtime: window.hub in every page the hub app shows (reference: dashboard guide runtime).
// The service worker adds this script at the top of each page, so it runs before the page's own scripts.
// It talks to the app around the page by postMessage only.
{
  const boot = document.currentScript.dataset; // slug, title, tree, path, theme, shell: set by the service worker
  const dark = matchMedia("(prefers-color-scheme: dark)");
  let theme = boot.theme === "light" || boot.theme === "dark" ? boot.theme : dark.matches ? "dark" : "light";
  document.documentElement.dataset.theme = theme;

  // opened on its own, outside the app: reopen it inside the app
  if (window.parent === window) {
    location.replace(`${boot.shell}#/a/${boot.slug}@${boot.tree}/${boot.path.split("/").map(encodeURIComponent).join("/")}`);
  }

  const calls = new Map();
  const listeners = new Map(); // collection -> Set of {next, error}
  const themeListeners = new Set();
  let nextCall = 1;

  function send(op, args) {
    return new Promise((resolve, reject) => {
      const id = nextCall++;
      calls.set(id, {resolve, reject});
      window.parent.postMessage({hub: 1, id, op, ...args}, location.origin);
    });
  }

  function snapshot(docs, fromCache) {
    const wrapped = docs.map((d) => ({id: d.id, exists: true, data: () => structuredClone(d.data)}));
    return {docs: wrapped, size: wrapped.length, empty: wrapped.length === 0, metadata: {fromCache},
            forEach: (callback) => wrapped.forEach(callback)};
  }

  function documentRef(collection, id) {
    return {
      id,
      async get() {
        const {docs} = await send("get", {collection});
        const found = docs.find((d) => d.id === id);
        return {id, exists: Boolean(found), data: () => (found ? structuredClone(found.data) : undefined)};
      },
      set: (data) => send("set", {collection, doc: id, data}),
      update: (data) => send("update", {collection, doc: id, data}),
      delete: () => send("delete", {collection, doc: id}),
    };
  }

  window.addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== window.parent || event.origin !== location.origin || message?.hub !== 1) return;
    if (message.re !== undefined) {
      const call = calls.get(message.re);
      calls.delete(message.re);
      if (message.ok) call?.resolve(message.result);
      else call?.reject(Object.assign(new Error(message.error?.message ?? "The hub refused the request"),
                                      {code: message.error?.code ?? "unknown"}));
    } else if (message.event === "snapshot") {
      for (const listener of listeners.get(message.collection) ?? []) listener.next(snapshot(message.docs, message.fromCache));
    } else if (message.event === "error") {
      for (const listener of listeners.get(message.collection) ?? []) listener.error?.(message.error);
    } else if (message.event === "theme" && message.theme !== theme) {
      theme = message.theme;
      document.documentElement.dataset.theme = theme;
      for (const callback of themeListeners) callback(theme);
    }
  });

  const hello = send("hello", {path: boot.path});

  const database = {
    collection(name) {
      return {
        id: name,
        doc: (id) => documentRef(name, id),
        async add(data) {
          const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          await send("set", {collection: name, doc: id, data});
          return documentRef(name, id);
        },
        async get() {
          const {docs, fromCache} = await send("get", {collection: name});
          return snapshot(docs, fromCache);
        },
        onSnapshot(next, error) {
          const listener = {next, error};
          if (!listeners.has(name)) {
            listeners.set(name, new Set());
            send("subscribe", {collection: name}).catch((reason) => listener.error?.(reason));
          }
          listeners.get(name).add(listener);
          return () => {
            listeners.get(name)?.delete(listener);
            if (listeners.get(name)?.size === 0) {
              listeners.delete(name);
              send("unsubscribe", {collection: name});
            }
          };
        },
      };
    },
  };

  window.hub = {
    artifact: {slug: boot.slug, title: boot.title, tree: boot.tree},
    get theme() { return theme; },
    onTheme(callback) {
      themeListeners.add(callback);
      return () => themeListeners.delete(callback);
    },
    async use(name) {
      if (name === "db") return database;
      // files written after publishing, under the artifact's assets/ folder (e.g. a job's traces)
      if (name === "assets") return {delete: (path) => send("delete-asset", {path})};
      const welcome = await hello;
      if (name === "user") return {id: async () => welcome.user.id, name: async () => welcome.user.name};
      if (name === "params") {
        let params = {...welcome.params};
        return {
          get: () => ({...params}),
          set(changes) {
            params = {...params, ...changes};
            send("params", {params});
          },
        };
      }
      throw new Error(`hub.use: there is no capability named ${name}`);
    },
  };
}
