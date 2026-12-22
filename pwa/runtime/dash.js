// The dash runtime: the part of claude.ai's dashboard runtime that hub pages written for it use (reference:
// dashboard guide runtime). The service worker adds d3 and this script after hub.js to the pages whose
// artifact.json lists "dash" in its runtime. A dataset is the page-data collection of the same name.
{
  const sources = new Map();   // dataset id -> {status, data, message}, loaded when first read
  const calcs = new Map();     // calc id -> {inputs, fn, title, description}
  const values = new Map();    // calc id -> {status, data, message}, worked out again after each change
  const drawings = new Map();  // name -> fn(el)
  const address = hub.use("params");
  let params = Object.fromEntries(new URLSearchParams(location.search)); // the app puts them in the frame's address
  let started = false;
  let pending = false;
  let width = innerWidth;

  function draw(name) {
    for (const el of document.querySelectorAll(`[data-draw="${CSS.escape(name)}"]`)) {
      try {
        drawings.get(name)(el);
      } catch (error) {
        console.error(`dash.draw("${name}")`, error);
      }
    }
  }

  // the data, a filter or the width changed: work the calcs out again and draw everything at the next frame
  function changed() {
    values.clear();
    if (!started || pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      for (const name of drawings.keys()) draw(name);
    });
  }

  function read(id) {
    if (calcs.has(id)) {
      if (!values.has(id)) {
        const calc = calcs.get(id);
        values.set(id, {status: "error", data: null, message: `${id} depends on itself`});
        const inputs = calc.inputs.map(read);
        const stopped = inputs.find((input) => input.status !== "ok" && input.status !== "loading");
        if (stopped) {
          values.set(id, {status: stopped.status, data: null, message: stopped.message});
        } else if (inputs.some((input) => input.status === "loading")) {
          values.set(id, {status: "loading", data: null, message: ""});
        } else {
          try {
            values.set(id, {status: "ok", data: calc.fn(...inputs.map((input) => input.data)), message: ""});
          } catch (error) {
            console.error(`dash.calc("${id}")`, error);
            values.set(id, {status: "error", data: null, message: error.message});
          }
        }
      }
      return values.get(id);
    }
    if (!sources.has(id)) {
      sources.set(id, {status: "loading", data: [], message: ""});
      hub.use("db").then((db) => db.collection(id).onSnapshot((snapshot) => {
        sources.set(id, {status: "ok", data: snapshot.docs.map((doc) => doc.data()), message: ""});
        changed();
      }, (error) => {
        sources.set(id, {status: "error", data: [], message: error?.message ?? String(error)});
        changed();
      }));
    }
    return sources.get(id);
  }

  window.dash = {
    // CSS references, so that they follow the theme: set them as styles, not as SVG attributes
    colors: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--hub-chart-${n})`),
    data(id) {
      const value = read(id);
      return {status: value.status, data: value.data, message: value.message, refreshing: false, truncated: false, meta: null};
    },
    calc(id, {inputs = [], fn, title = "", description = ""}) {
      calcs.set(id, {inputs, fn, title, description});
      changed();
    },
    draw(name, fn) {
      if (fn !== undefined) drawings.set(name, fn);
      if (started && drawings.has(name)) draw(name);
    },
    params: () => ({...params}),
    setParams(changes) {
      params = {...params, ...changes};
      address.then((saved) => saved.set(changes));
      changed();
    },
  };

  addEventListener("resize", () => {
    if (innerWidth === width) return;
    width = innerWidth;
    changed();
  });
  // the page's own scripts have run: draw everything once, then again at each change
  document.addEventListener("DOMContentLoaded", () => {
    started = true;
    for (const name of drawings.keys()) draw(name);
  });
}
