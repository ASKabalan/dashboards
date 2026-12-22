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

## Theme and artifact

```js
hub.theme;                       // "light" or "dark"; also <html data-theme="...">
hub.onTheme((theme) => redraw());
hub.artifact;                    // {slug, title, tree}: tree is the git id of the files shown
```

## The dash runtime

Pages published with `runtime: ["dash"]` also get `window.dash`, for pages written for claude.ai's dash runtime (the jobs dashboard): `dash.data`, `dash.calc`, `dash.draw`, `dash.params`, `dash.setParams`, and the `data-source`, `data-draw`, `data-row` and `data-field` attributes. New pages use `hub.use` instead.
