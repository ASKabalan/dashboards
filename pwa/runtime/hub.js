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
    } else if (message.event === "comments") {
      anchors = Array.isArray(message.anchors) ? message.anchors : [];
      scheduleHighlights();
    } else if (message.event === "comment-focus") {
      const passage = ranges.get(message.id);
      if (passage) {
        (passage.startContainer.parentElement ?? document.body).scrollIntoView({block: "center", behavior: "smooth"});
        if (window.Highlight) {
          CSS.highlights.set("hub-comment-focus", new Highlight(passage));
          setTimeout(() => CSS.highlights.delete("hub-comment-focus"), 1600);
        }
      }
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

  // ---- comments: the passage selected for a new comment, and the highlights of the open threads' passages ----
  // A passage is found by its text: the page's text with each run of white space as one space, the passage
  // (exact) and the words before and after it (prefix, suffix), as the W3C Web Annotation Data Model's Text
  // Quote Selector (section 4.2.4). Highlights use the CSS Custom Highlight API, which leaves the page's DOM alone.
  let anchors = [];          // the open threads' passages on this page: [{id, exact, prefix, suffix}]
  let ranges = new Map();    // thread id -> Range of its passage, where the page has it
  let reported = null;       // the ids found, as last told to the app
  let highlightTimer = null;
  let selectionTimer = null;
  const highlightStyle = document.createElement("style");
  highlightStyle.textContent = "::highlight(hub-comment) { background-color: rgb(255 196 0 / .35); }"
    + " ::highlight(hub-comment-focus) { background-color: rgb(255 140 0 / .6); }";
  (document.head ?? document.documentElement).append(highlightStyle);

  // the page's visible text, and for each of its characters the text node and offset it comes from
  function textIndex() {
    const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest("script, style, noscript, template, textarea")
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    const starts = [];   // the text position where each node's characters start
    const nodeOf = [];   // for each character: the index of its node
    const offsetOf = []; // for each character: its offset in that node
    const characters = [];
    let blank = true;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      starts.push(characters.length);
      const value = node.nodeValue;
      for (let i = 0; i < value.length; i += 1) {
        const space = /\s/.test(value[i]);
        if (space && blank) continue;
        characters.push(space ? " " : value[i]);
        nodeOf.push(nodes.length);
        offsetOf.push(i);
        blank = space;
      }
      nodes.push(node);
    }
    starts.push(characters.length);
    return {text: characters.join(""), nodes, starts, nodeOf, offsetOf};
  }

  // the text position of a range's boundary point: the first character at or after it
  function positionOf(index, container, offset) {
    const k = container.nodeType === Node.TEXT_NODE ? index.nodes.indexOf(container) : -1;
    if (k !== -1) {
      let at = index.starts[k];
      while (at < index.starts[k + 1] && index.offsetOf[at] < offset) at += 1;
      return at;
    }
    const point = document.createRange();
    point.setStart(container, offset);
    let low = 0;
    let high = index.nodes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (point.comparePoint(index.nodes[middle], 0) < 0) low = middle + 1;
      else high = middle;
    }
    return index.starts[low];
  }

  function applyHighlights() {
    const index = textIndex();
    ranges = new Map();
    for (const anchor of anchors) {
      const exact = String(anchor.exact ?? "").replace(/\s+/g, " ").trim();
      const prefix = String(anchor.prefix ?? "");
      const suffix = String(anchor.suffix ?? "");
      // of the places that have the passage, the one whose text around it matches most of prefix and suffix
      let best = -1;
      let bestScore = -1;
      for (let at = exact ? index.text.indexOf(exact) : -1; at !== -1; at = index.text.indexOf(exact, at + 1)) {
        let score = 0;
        while (score < prefix.length && index.text[at - 1 - score] === prefix[prefix.length - 1 - score]) score += 1;
        for (let i = 0; i < suffix.length && index.text[at + exact.length + i] === suffix[i]; i += 1) score += 1;
        if (score > bestScore) [best, bestScore] = [at, score];
      }
      if (best === -1) continue;
      const last = best + exact.length - 1;
      const passage = document.createRange();
      passage.setStart(index.nodes[index.nodeOf[best]], index.offsetOf[best]);
      passage.setEnd(index.nodes[index.nodeOf[last]], index.offsetOf[last] + 1);
      ranges.set(anchor.id, passage);
    }
    if (window.Highlight) CSS.highlights.set("hub-comment", new Highlight(...ranges.values()));
    const found = [...ranges.keys()].sort().join(" ");
    if (found !== reported) {
      reported = found;
      send("anchored", {found: [...ranges.keys()]});
    }
  }

  // at most every 0.4 s, and again after the page last changed (pages that draw their text with scripts)
  function scheduleHighlights() {
    if (highlightTimer) return;
    highlightTimer = setTimeout(() => {
      highlightTimer = null;
      applyHighlights();
    }, 400);
  }
  new MutationObserver(() => { if (anchors.length) scheduleHighlights(); })
    .observe(document.documentElement, {childList: true, subtree: true, characterData: true});

  // the passage selected, for a comment typed in the app
  document.addEventListener("selectionchange", () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      const selection = document.getSelection();
      let quote = null;
      if (selection?.rangeCount && !selection.isCollapsed) {
        const range = selection.getRangeAt(0);
        const index = textIndex();
        let start = positionOf(index, range.startContainer, range.startOffset);
        let end = positionOf(index, range.endContainer, range.endOffset);
        while (start < end && index.text[start] === " ") start += 1;
        while (end > start && index.text[end - 1] === " ") end -= 1;
        if (end > start && end - start <= 4000) {
          quote = {exact: index.text.slice(start, end), prefix: index.text.slice(Math.max(0, start - 32), start),
                   suffix: index.text.slice(end, end + 32)};
        }
      }
      // a selection that ends because the app around the page was touched stays the passage to comment on
      if (quote || document.hasFocus()) send("selection", {quote});
    }, 250);
  });

  // a highlighted passage tapped: its thread opens in the app
  document.addEventListener("click", (event) => {
    if (!ranges.size || !document.getSelection()?.isCollapsed) return;
    const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    const fallback = caret ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const [node, offset] = caret ? [caret.offsetNode, caret.offset] : fallback ? [fallback.startContainer, fallback.startOffset] : [null, 0];
    if (!node) return;
    for (const [id, passage] of ranges) {
      if (passage.isPointInRange(node, offset)) {
        send("comment-open", {id});
        return;
      }
    }
  });
}
