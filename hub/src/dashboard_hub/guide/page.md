# Writing a page for the hub

A page is a folder with `index.html` at its top and every file it uses inside it. A single `.html` file, a `.md` document and a media file can be published too: the hub wraps them.

## Rules

1. **Load every file by a path relative to the page**: `<script src="app.js">`, `<img src="figures/a.png">`. A path that starts with `/` points outside the artifact.
2. **Do not depend on the network.** `publish` downloads what the page loads from other sites (scripts, styles, fonts, images) into `vendor/` and points the page there. Requests the page makes while it runs (`fetch`) reach only the hub's own site: put data in files beside the page, or in page data (`runtime` topic).
3. **Keep files small**: GitHub warns above 50 MiB and refuses 100 MiB. Prefer WebP or PNG over uncompressed images, and MP4 (H.264) for video.
4. **Fit phones, tablets and desktops**: `<meta name="viewport" content="width=device-width, initial-scale=1">`, layouts that reflow below 700 px, no fixed widths above 360 px, touch targets of at least 44 px, no information shown only on hover.
5. **Follow the theme**: use the tokens (`tokens` topic) with a fallback, e.g. `color: var(--hub-fg, #1f1e1b)`. In the hub, `<html data-theme="light">` or `"dark"` is set for you; outside it, use `@media (prefers-color-scheme: dark)`.
6. **Keep state in page data**, through `hub.use("db")` (`runtime` topic), not in `localStorage`: page data follows the user across devices and agents can read it.
7. **Title**: `<title>` is the gallery title unless `publish` is given one.
8. **Thumbnail** (optional): `thumb.png`, and `thumb-dark.png` for the dark theme, at the top of the folder, 1200×630. Or `<link rel="artifact-thumbnail" href="cover.png">`. Without one, the gallery draws a title card.
9. **Check before publishing**: `dashboard check DIR` (tool `check`) lists missing files, absolute paths, network loads and oversized files.

## Kinds

| kind | what | usually made by |
|---|---|---|
| `page` | any HTML page, tool or explainer | any agent |
| `document` | text to read, from Markdown | `publish doc.md` |
| `dashboard` | figures and tables that a script refreshes | `/jobs` |
| `code-diff` | a code review page with comments | `/code-diff` |
| `study-guide` | a paper's study guide, many pages | `/expand` |
| `media` | one video, image or PDF | `publish file.mp4` |

## Pen and touch

The hub runs on a tablet with a pen. For drawing or handwriting surfaces:

- Listen to `pointerdown`, `pointermove` and `pointerup`. `event.pointerType` is `pen`, `touch` or `mouse`; `event.pressure` goes from 0 to 1.
- Read `event.getCoalescedEvents()` in `pointermove` for smooth strokes.
- Set `touch-action: none` on the surface so that the pen and fingers do not scroll the page.
- Ignore `touch` pointers while a `pen` pointer is down, so that the palm does not draw.

## Updating an artifact later

Record how to rebuild it when publishing: `source_update`, e.g. `/code-diff update spherical-backbones`. Another agent then calls `get_artifact SLUG` and runs that command. Without one, it pulls the files (`pull_artifact`), edits them and publishes them with `base_version`.
