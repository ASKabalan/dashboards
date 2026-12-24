# The hub's data repository

This repository holds the artifacts published with [dashboard-hub](https://github.com/ASKabalan/dashboards): web pages, documents, dashboards, code-diff pages, study guides and media. It holds data only. The app that shows them is served from the public `dashboards` repository, and it reads this repository with a token kept on the device.

Keep this repository **private**. GitHub Pages sites and forks of public repositories are public, so neither suits it.

## Layout

```
hub.json                                     the hub's title and its list of folders
artifacts/<slug>/artifact.json               the artifact's metadata (below)
artifacts/<slug>/index.html                  the page, and every file it loads, by relative paths
artifacts/<slug>/db/<collection>/<doc>.json  page data, written by the page or by an agent
artifacts/<slug>/assets/                     files written after publishing (a job's traces and plots)
artifacts/<slug>/notes/<thread>.json         comment threads left in the app (below)
artifacts/<slug>/notes/<thread>/<entry>.png  a handwritten comment or reply, and <entry>.json its strokes (below)
```

- `<slug>` is the artifact's id: lowercase letters, digits and dashes, at most 80 characters. It never changes, even when the title does.
- A version of an artifact is a commit that changed its own files. Changes to `artifact.json`, `db/`, `assets/` and `notes/` do not make a new version, and publishing a new version keeps them.
- Commits made by the tools start with `Publish`, `Update`, `Organise`, `Data`, `Comment`, `Write` or `Delete`, then the slug.

## artifact.json

| key | meaning |
|---|---|
| `slug` | the folder's name |
| `title`, `description` | shown in the gallery |
| `kind` | `page`, `document`, `dashboard`, `code-diff`, `study-guide` or `media` |
| `folder` | the gallery folder, nested with `/`, e.g. `Research/Spherical`; `""` for the top level |
| `tags` | free tags |
| `pinned`, `archived` | gallery flags |
| `created`, `updated` | UTC times in ISO 8601; `updated` changes with the files only |
| `entry` | the page that opens first: `index.html` |
| `thumbnail` | `{"light": path, "dark": path}`, or `null` for a title card drawn by the app |
| `runtime` | what the app gives the page: `hub` always, `dash` for pages written for the dash runtime |
| `source` | `skill` that made it, `update` (the command that rebuilds it, e.g. `/jobs compute-jobs`), `harness`, `model` |

## hub.json

```json
{"version": 1, "title": "Dashboard", "folders": ["Research", "Research/Spherical"],
 "layout": {"": {"items": ["f:Research", {"separator": "Reviews", "id": "3f9a1c2e"}, "d:compute-jobs"]}}}
```

`layout` is written by the app when folders, dashboards and separators are dragged into place. For each folder
(`""` is the top level) it holds one list, `items`, in the order shown: the folders inside it (`"f:"` and the
folder's path), its dashboards (`"d:"` and the slug) and the separators. Folders and dashboards it does not list
come first: folders by name, then dashboards newest first. A layout written before 2026-12-24 holds two lists
instead, `folders` (paths) and `dashboards` (slugs), shown one after the other, and the app still reads it. The
tools keep `layout` as it is.

## Comments: `notes/<thread>.json`

The app writes one file per comment thread. Agents read them with `dashboard notes list` and answer with `dashboard notes reply` and `dashboard notes resolve`; `dashboard notes transcribe` stores what a handwritten entry says.

```json
{
  "id": "20261222T150000-ab12cd",
  "status": "open",
  "created": "2026-12-22T15:00:00.000Z",
  "anchor": {"type": "CssSelector", "value": "body > main > section:nth-of-type(2) > p:nth-of-type(3)",
             "text": "The start of the paragraph's text", "tag": "p",
             "path": "index.html", "tree": "<git id of the artifact's folder>"},
  "entries": [
    {"id": "mjgk2a1x-4f2a9c", "author": "Wassim", "at": "2026-12-22T15:00:00.000Z", "text": "the comment"},
    {"id": "4be1c9d02a77", "author": "Claude Code", "at": "2026-12-22T15:20:00Z", "text": "a reply"},
    {"id": "mjgk3b2y-9e1d0a", "author": "Wassim", "at": "2026-12-22T15:30:00.000Z", "text": "",
     "ink": {"png": "notes/20261222T150000-ab12cd/mjgk3b2y-9e1d0a.png",
             "strokes": "notes/20261222T150000-ab12cd/mjgk3b2y-9e1d0a.json", "paper": "lines"},
     "transcript": "the handwriting, as an agent read it"}
  ]
}
```

- `anchor` is the element of the page `path` that the comment is on: a paragraph, a figure, a chart or any other block chosen in the app's comment mode. `value` is its CSS selector, a W3C Web Annotation CSS Selector (section 4.2.2 of the Web Annotation Data Model); `text` is the start of its text, at most 200 characters with each run of white space as one space (empty for an image or a chart); `tag` is its tag name. An image (`tag` `img`) also has `alt`, its description, and `file`, its path in the artifact (its address when it comes from elsewhere, empty when the page holds it). The app finds the element by its selector, or by its tag and text once the page has changed. `tree` is the version the comment was made on.
- `status` is `open` or `resolved`. `entries` are the comment and its replies, oldest first. A reply adds an entry; the app merges entries by `id`, so a reply from the app and one from an agent made at the same time are both kept.
- In the app any entry can be edited or deleted. An edited entry has `edited`, when it was changed; a handwritten one whose drawing changed has its PNG and strokes written again under the same names, and no `transcript`. A deleted reply goes, with its files. A deleted comment whose replies stay keeps only `id`, `author`, `at`, an empty `text` and `deleted`, when it was deleted; a thread left with nothing else goes, its file with it. When the app merges, an entry edited or deleted later replaces the older copy.
- A comment or a reply written by hand with the app's pen card has `ink`: the paths, in the artifact's folder, of its PNG and of its strokes, and the paper it was written on (`lines`, `squares` or `blank`). Its `text` is what was typed with it, often empty. The PNG is the drawing alone on white, in its colours, cropped to it, with its long edge between 400 and 1568 pixels. The strokes file is `{width, height, paper, svg}`: the paper's size in CSS pixels, and the drawing as js-draw saves it (an SVG document, as text, in CSS pixels of the paper). A drawing made before the app used js-draw has `strokes: [{size, color, points: [[x, y, pressure, t]]}]` in place of `svg`: the pen's width at half pressure and its colour (`ink`, near black, or a hex colour), CSS pixels of the paper, the pen's pressure from 0 to 1 (0.5 for a finger or a mouse), and milliseconds from the first stroke.
- `transcript` is what an agent read in a handwritten entry (`dashboard notes transcribe`), so that later readers get the text.

## Making one

1. Create an empty private repository, e.g. `gh repo create OWNER/my-dashboard --private`.
2. Install the tools: `uv tool install "git+https://github.com/ASKabalan/dashboards#subdirectory=hub"`.
3. Run `dashboard init --repo OWNER/my-dashboard`. It makes the first commit (this README and `hub.json`) and records the repository in `~/.config/dashboard/config.json`.
4. Open the app, then Settings. Give the repository and a fine-grained token made at [github.com/settings/personal-access-tokens](https://github.com/settings/personal-access-tokens): Repository access "Only select repositories" with this repository only, and the Contents permission set to "Read and write".
5. Optional: register the MCP server with your agent: the command is `dashboard-mcp`, over stdio.
