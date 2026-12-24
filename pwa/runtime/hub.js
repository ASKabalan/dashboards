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
                                      {...message.error, code: message.error?.code ?? "unknown"}));
    } else if (message.event === "snapshot") {
      for (const listener of listeners.get(message.collection) ?? []) listener.next(snapshot(message.docs, message.fromCache));
    } else if (message.event === "error") {
      for (const listener of listeners.get(message.collection) ?? []) listener.error?.(message.error);
    } else if (message.event === "theme" && message.theme !== theme) {
      theme = message.theme;
      document.documentElement.dataset.theme = theme;
      for (const callback of themeListeners) callback(theme);
    } else if (message.event === "comment-mode") {
      setCommentMode(Boolean(message.on));
    } else if (message.event === "comments") {
      anchors = Array.isArray(message.anchors) ? message.anchors : [];
      if (commentMode) locateTargets();
    } else if (message.event === "comment-focus") {
      // a comment opened in the app: its element, outlined and brought into view
      picked = targets.get(message.id) ?? null;
      picked?.scrollIntoView({block: "start", behavior: "smooth"});
      schedulePlacing();
    } else if (message.event === "comment-pick") {
      if (message.action === "wider" && picked && widerOf(picked)) pick(widerOf(picked));
      if (message.action === "clear") {
        picked = null;
        schedulePlacing();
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

  // the MCP servers set in the app's Settings, under Connectors: the app calls them with their tokens (lib/mcp.js),
  // which the page never sees. callTool and listTools have the shapes of claude.ai's mcp capability.
  const connectors = Object.freeze({
    callTool: (server, tool, input, options) => send("mcp-call", {server, tool, input, cache: options?.cache}),
    listTools: (server) => send("mcp-list", {server}),
  });

  window.hub = {
    artifact: {slug: boot.slug, title: boot.title, tree: boot.tree},
    get theme() { return theme; },
    onTheme(callback) {
      themeListeners.add(callback);
      return () => themeListeners.delete(callback);
    },
    async use(name) {
      if (name === "db") return database;
      if (name === "mcp") return connectors;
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

  // ---- comments: comment mode, which the app's comment button turns on. A tap (or a click) on a paragraph, a
  // figure, a chart or any other block of the page chooses it for a new comment, and each open comment has a marker
  // on its element. An element is kept as a CSS selector (W3C Web Annotation Data Model, section 4.2.2) with the
  // start of its text, to find it again once the page has changed. The outlines and markers are drawn in a layer of
  // their own over the page: the page's elements are left as they are.
  let commentMode = false;
  let anchors = [];        // the comments on this page: [{id, value, text, tag, open, initial, title}]
  let targets = new Map(); // comment id -> its element, where the page has it
  let markers = new Map(); // comment id -> its marker, for the open comments whose element was found
  let markersKey = null;   // the markers drawn, so that they are rebuilt only when they change
  let reported = null;     // the ids found, as last told to the app
  let picked = null;       // the element chosen for a new comment, or the element of the comment opened
  let hovered = null;      // the element a click would choose, under a mouse
  let placing = 0;         // the animation frame that places the outlines and markers
  let locating = 0;        // the timer that finds the elements again after the page changed

  const layer = document.createElement("hub-comment-layer");
  layer.style.cssText = "position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; display: none;";
  const shadow = layer.attachShadow({mode: "open"});
  shadow.innerHTML = `<style>
    .box { position: fixed; display: none; border-radius: 4px; pointer-events: none; }
    .hover { outline: 2px dashed var(--hub-accent, #2c5d8f); outline-offset: 2px; }
    .picked { outline: 3px solid var(--hub-accent, #2c5d8f); outline-offset: 2px; background: rgb(44 93 143 / .08); }
    .marker { position: fixed; display: none; width: 30px; height: 30px; margin: 0; padding: 0; border: 2px solid #fff;
              border-radius: 15px 15px 15px 3px; background: var(--hub-accent, #2c5d8f); color: var(--hub-accent-fg, #fff);
              font: 600 14px/26px system-ui, sans-serif; text-align: center; cursor: pointer; pointer-events: auto;
              box-shadow: 0 1px 5px rgb(0 0 0 / .35); }
  </style><div class="box hover"></div><div class="box picked"></div>`;
  const [hoverBox, pickedBox] = shadow.querySelectorAll(".box");

  function setCommentMode(on) {
    commentMode = on;
    picked = null;
    hovered = null;
    // last in the document, over the page; put back if the page's scripts took it out
    if (on && !layer.isConnected) document.documentElement.append(layer);
    layer.style.display = on ? "block" : "none";
    if (on) locateTargets();
  }

  // what a tap chooses: the paragraph, figure, chart, card or other block that holds what was tapped
  function commentable(element) {
    let node = element;
    while (node.ownerSVGElement) node = node.ownerSVGElement; // a drawing, whole
    node = node.closest(".katex-display") ?? node.closest(".katex")?.parentElement ?? node; // a formula, displayed or in its line
    while (node.parentElement && node !== document.body && !node.matches("img, svg, canvas, video, audio, iframe, object, embed, .katex-display")
           && ["inline", "contents"].includes(getComputedStyle(node).display)) node = node.parentElement;
    return node === document.body || node === document.documentElement ? null : node;
  }

  // Wider: the nearest element around it that is larger on screen (a wrapper of the same size would change nothing)
  function widerOf(element) {
    const box = element.getBoundingClientRect();
    for (let node = element.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      const around = node.getBoundingClientRect();
      if (around.width > box.width + 1 || around.height > box.height + 1) return node;
    }
    return null;
  }

  // a CSS selector that finds the element again: from the nearest element with an id of its own, or from body
  function selectorOf(element) {
    const parts = [];
    for (let node = element; node.parentElement && node !== document.body; node = node.parentElement) {
      if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) return [`#${CSS.escape(node.id)}`, ...parts].join(" > ");
      const same = [...node.parentElement.children].filter((sibling) => sibling.localName === node.localName);
      parts.unshift(same.length > 1 ? `${node.localName}:nth-of-type(${same.indexOf(node) + 1})` : node.localName);
    }
    return ["body", ...parts].join(" > ");
  }

  // its text as shown (blocks apart, hidden parts left out), each run of white space as one space
  function textOf(element) {
    return (element.innerText ?? element.textContent).replace(/\s+/g, " ").trim();
  }

  // an element chosen for a new comment: the app opens its comment box
  function pick(element) {
    picked = element;
    hovered = null;
    schedulePlacing();
    // above the comment box, which covers the bottom of the page
    const box = element.getBoundingClientRect();
    if (box.top > innerHeight * 0.4 || box.bottom < 0) element.scrollIntoView({block: "start", behavior: "smooth"});
    // an image, which has no text: its description and its file, for an agent to know it without opening the page.
    // The file is its path in the artifact, its address when it comes from elsewhere, empty when the page holds it (data:, blob:).
    let image = {};
    if (element.localName === "img") {
      const address = element.currentSrc || element.src;
      const root = new URL("../".repeat(boot.path.split("/").length - 1) || "./", location.href).href;
      image = {alt: element.alt.slice(0, 300),
               file: address.startsWith(root) ? decodeURIComponent(address.slice(root.length).split(/[?#]/)[0])
                 : /^https?:/.test(address) ? address.slice(0, 500) : ""};
    }
    send("comment-picked", {anchor: {value: selectorOf(element), text: textOf(element).slice(0, 200), tag: element.localName, ...image},
                            wider: Boolean(widerOf(element))});
  }

  // Each comment's element: by its selector while its text starts the same; else the element of its tag whose text
  // starts so; else by its selector alone (its text was changed, as a comment may ask).
  function locateTargets() {
    targets = new Map();
    for (const anchor of anchors) {
      let element = null;
      try {
        element = document.querySelector(String(anchor.value));
      } catch {
        element = null; // not a selector this browser reads
      }
      const start = String(anchor.text ?? "").slice(0, 60);
      if (start && !(element && textOf(element).startsWith(start)) && /^[a-z][a-z0-9-]*$/i.test(String(anchor.tag ?? ""))) {
        const candidates = document.querySelectorAll(anchor.tag);
        const same = candidates.length <= 5000 ? [...candidates].find((candidate) => textOf(candidate).startsWith(start)) : null;
        element = same ?? element;
      }
      if (element) targets.set(anchor.id, element);
    }
    const shown = anchors.filter((anchor) => anchor.open && targets.has(anchor.id));
    const key = JSON.stringify(shown.map((anchor) => [anchor.id, anchor.initial, anchor.title]));
    if (key !== markersKey) {
      markersKey = key;
      for (const marker of markers.values()) marker.remove();
      markers = new Map(shown.map((anchor) => {
        const marker = document.createElement("button");
        marker.type = "button";
        marker.className = "marker";
        marker.dataset.thread = anchor.id;
        marker.textContent = String(anchor.initial ?? "").slice(0, 2);
        marker.title = String(anchor.title ?? "");
        marker.setAttribute("aria-label", `Comment: ${marker.title}`);
        shadow.append(marker);
        return [anchor.id, marker];
      }));
    }
    const found = [...targets.keys()].sort().join(" ");
    if (found !== reported) {
      reported = found;
      send("anchored", {found: [...targets.keys()]});
    }
    schedulePlacing();
  }

  function schedulePlacing() {
    if (!placing) placing = requestAnimationFrame(place);
  }

  // The outlines on the chosen element and on the one under the mouse; the markers at the top right corner of their
  // element, side by side when several comments share one, and hidden while their element is out of view.
  function place() {
    placing = 0;
    if (!commentMode) return;
    for (const [box, element] of [[hoverBox, hovered === picked ? null : hovered], [pickedBox, picked]]) {
      const rect = element?.isConnected ? element.getBoundingClientRect() : null;
      box.style.display = rect ? "block" : "none";
      if (rect) Object.assign(box.style, {left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`});
    }
    const ranks = new Map();
    for (const [id, marker] of markers) {
      const element = targets.get(id);
      const rect = element?.isConnected ? element.getBoundingClientRect() : null;
      const visible = rect && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
      marker.style.display = visible ? "block" : "none";
      if (!visible) continue;
      const rank = ranks.get(element) ?? 0;
      ranks.set(element, rank + 1);
      marker.style.left = `${Math.min(Math.max(rect.right - 18 - rank * 34, 4), innerWidth - 34)}px`;
      marker.style.top = `${Math.min(Math.max(rect.top - 15, 4), innerHeight - 34)}px`;
    }
  }

  // in comment mode the page's own handlers get no taps or clicks: a tap chooses, links do not open, and a long
  // press opens no menu
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "dblclick", "auxclick", "contextmenu"]) {
    window.addEventListener(type, (event) => {
      if (!commentMode) return;
      event.stopImmediatePropagation();
      if (type === "contextmenu") event.preventDefault();
    }, {capture: true, passive: type.startsWith("touch")});
  }

  window.addEventListener("click", (event) => {
    if (!commentMode) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const marker = event.composedPath().find((node) => node instanceof Element && node.parentNode === shadow && node.classList.contains("marker"));
    if (marker) {
      picked = targets.get(marker.dataset.thread) ?? null;
      schedulePlacing();
      send("comment-open", {id: marker.dataset.thread});
      return;
    }
    const element = event.target instanceof Element && event.target !== layer ? commentable(event.target) : null;
    if (element) pick(element);
  }, {capture: true});

  // with a mouse, an outline shows what a click would choose
  window.addEventListener("pointermove", (event) => {
    if (!commentMode || event.pointerType !== "mouse") return;
    const element = event.target instanceof Element && event.target !== layer ? commentable(event.target) : null;
    if (element !== hovered) {
      hovered = element;
      schedulePlacing();
    }
  }, {capture: true, passive: true});
  document.documentElement.addEventListener("mouseleave", () => {
    if (hovered) {
      hovered = null;
      schedulePlacing();
    }
  });

  window.addEventListener("keydown", (event) => {
    if (commentMode && event.key === "Escape") send("comment-escape", {});
  }, {capture: true});

  // the outlines and markers follow their elements when the page scrolls, resizes or changes
  window.addEventListener("scroll", () => { if (commentMode) schedulePlacing(); }, {capture: true, passive: true});
  window.addEventListener("resize", () => { if (commentMode) schedulePlacing(); });
  new MutationObserver(() => {
    if (!commentMode) return;
    schedulePlacing();
    if (!locating) {
      locating = setTimeout(() => {
        locating = 0;
        locateTargets();
      }, 400);
    }
  }).observe(document.documentElement, {childList: true, subtree: true, characterData: true, attributes: true});
}
