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
artifacts/<slug>/notes/                      annotations
```

- `<slug>` is the artifact's id: lowercase letters, digits and dashes, at most 80 characters. It never changes, even when the title does.
- A version of an artifact is a commit that changed its own files. Changes to `artifact.json`, `db/`, `assets/` and `notes/` do not make a new version, and publishing a new version keeps them.
- Commits made by the tools start with `Publish`, `Update`, `Organise`, `Data`, `Write` or `Delete`, then the slug.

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
 "layout": {"": {"folders": ["Research", {"separator": "Reviews", "id": "3f9a1c2e"}],
                 "dashboards": ["compute-jobs"]}}}
```

`layout` is written by the app when folders and dashboards are dragged into place. For each folder (`""` is the
top level) it holds the order of the folders inside it and of its dashboards, with the separators placed among
them. Folders and dashboards it does not list come first: folders by name, dashboards newest first. The tools
keep `layout` as it is.

## Making one

1. Create an empty private repository, e.g. `gh repo create OWNER/my-dashboard --private`.
2. Install the tools: `uv tool install "git+https://github.com/ASKabalan/dashboards#subdirectory=hub"`.
3. Run `dashboard init --repo OWNER/my-dashboard`. It makes the first commit (this README and `hub.json`) and records the repository in `~/.config/dashboard/config.json`.
4. Open the app, then Settings. Give the repository and a fine-grained token made at [github.com/settings/personal-access-tokens](https://github.com/settings/personal-access-tokens): Repository access "Only select repositories" with this repository only, and the Contents permission set to "Read and write".
5. Optional: register the MCP server with your agent: the command is `dashboard-mcp`, over stdio.
