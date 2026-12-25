# The hub runtime

The hub app gives every page `window.hub`, before the page's own scripts run. Outside the app (a file opened from disk) `window.hub` is undefined: test for it, and fall back to showing the page without its data.

```js
if (window.hub) { /* page data, user, params */ } else { /* read-only view */ }
```

## Page data: `hub.use("db")`

Page data is a set of collections of JSON documents, stored in the hub as `db/<collection>/<doc>.json`. Agents read and write the same documents with `db_list`, `db_get`, `db_set` and `db_delete`.

```js
const db = await hub.use("db");
const comments = db.collection("comments");

// live view: called at once with the copy kept on the device, then at every change
const stop = comments.onSnapshot((snap) => {
  for (const d of snap.docs) render(d.id, d.data());
  // snap.metadata.fromCache is true until the hub has been reached
}, (error) => showError(error.code));

await comments.doc("c-1").set({body: "text", author: "me"});   // create or replace
await comments.doc("c-1").update({resolved: true});            // change some fields
await comments.doc("c-1").delete();
const ref = await comments.add({body: "text"});                // new document, ref.id is its id
const snap = await comments.get();                             // once, without listening
const doc = await comments.doc("c-1").get();                   // {id, exists, data()}
```

- Collection and document ids: letters, digits, `.`, `_` and `-`, at most 128.
- Each write becomes a commit in the hub. Write on user actions (save, add, resolve), not on every keystroke. Writes to the same document within two seconds are sent as one.
- Writes made offline are kept on the device and sent when the network returns.
- When two devices write the same document, the last write wins.
- Keep each document under 1 MB. Put large data in files beside the page instead.

## Files written after publishing: `hub.use("assets")`

An artifact's `assets/` folder holds files that change without making a new version of the page, such as a job's traces and plots, written by an agent with `dashboard write`. The page links to them by relative paths (`assets/traces/123.out.txt`), and the app serves the newest copy it has listed.

```js
const assets = await hub.use("assets");
await assets.delete("assets/traces/123.out.txt");   // removed from the hub at the next sync of the app
```

## The user: `hub.use("user")`

```js
const user = await hub.use("user");
await user.id();    // stable id, e.g. the GitHub login
await user.name();  // display name from the app's settings
```

## The address: `hub.use("params")`

Keeps a view's state (a selected tab, a filter) in the app's address, so that a link reopens the same view.

```js
const params = await hub.use("params");
params.get();               // {tab: "runs"}
params.set({tab: "plots"}); // merges, then updates the address
```

## Connectors: `hub.use("mcp")`

The app's Settings list MCP servers under Connectors: Hugging Face, Google Calendar (signed in with Google), Notion (signed in with Notion), or any server with an https:// address. A page calls their tools by the connector's name, and the app sends each call with the connector's token, which the page never sees. The calls have the shapes of claude.ai's `mcp` capability, so a page made for claude.ai needs `claude.use("mcp")` changed to `hub.use("mcp")` and nothing else.

```js
const mcp = await hub.use("mcp");
const WEEK = 7 * 24 * 3600 * 1000;
const result = await mcp.callTool("Hugging Face", "hf_fs",
  {operations: [{cmd: "cat", args: ["hf://datasets/OWNER/NAME/results.json"]}]},
  {cache: {staleTime: WEEK, gcTime: WEEK}});
result.payload;            // structuredContent, else the first text block parsed as JSON, else that text
result.content;            // the tool's content blocks
result.cache?.storedAt;    // set when the result came from the device: when it was read from the server
const {servers} = await mcp.listTools();  // [{server, authStatus, tools: [{name, description, annotations}]}]
```

- The hub provides `callTool` and `listTools`.
- A result is kept on the device only when the call passes `cache`. It is served while it is younger than `staleTime`, kept for `gcTime` (5 minutes by default, a week at most), and read again from the server with `refresh: true`. Kept results let the page work offline.
- A failed call rejects with `error.code`:
  - `server_not_connected`: no connector of that name in Settings;
  - `needs_reauth`: the server refused the token, or the Google or Notion sign-in must be done again;
  - `server_unavailable`: the device is offline or the server cannot be reached, with `retryable: true`;
  - `tool_error`: the tool reported a failure, and `error.result` is its result;
  - `upstream_error`: any other failure.

## Theme and artifact

```js
hub.theme;                       // "light" or "dark"; also <html data-theme="...">
hub.onTheme((theme) => redraw());
hub.artifact;                    // {slug, title, tree}: tree is the git id of the files shown
```

## The dash runtime

Pages published with `runtime: ["dash"]` (CLI: `--runtime dash`) also get d3 7.9.2 as `window.d3` and `window.dash`, the part of claude.ai's dashboard runtime that the jobs dashboard uses. A dataset is the page-data collection of the same name: each of its documents is a row.

```js
dash.calc("totals", {inputs: ["jobs"], fn: (jobs) => [{running: d3.sum(jobs, (r) => r.n_running)}]});
dash.draw("t-running", (el) => {            // fills every element with data-draw="t-running"
  const t = dash.data("totals");             // {status: "loading" | "ok" | "error", data, message}
  el.textContent = t.status === "ok" ? String(t.data[0].running) : "—";
});
dash.params();                               // {subject: "s2fft"}: from the app's address
dash.setParams({subject: "s2fft"});          // merges, updates the address, draws again
dash.colors[0];                              // "var(--hub-chart-1)": set it as a style
```

- `dash.data(id)` loads the collection `id` when first read. Until it arrives, `status` is `"loading"` and `data` is `[]` (`null` for a calc).
- `dash.calc(id, {inputs, fn})`: `fn` gets each input's rows (datasets or other calcs) and returns plain data, read like a dataset. It runs again when an input or a param changes.
- `dash.draw(name, fn)` runs `fn(el)` once the page's scripts have run, then again whenever data, a param or the window's width changes; `dash.draw(name)` runs it again now.
- The `data-source`, `data-field`, `data-where` and `data-row` attributes may stay in a page; the hub does not use them.
- New pages use `hub.use` instead.
