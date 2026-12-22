# dashboards

An artifact hub that any agent can publish to: web pages, documents, dashboards, code-diff pages, study guides and media, kept in your own private GitHub repository and shown by an app on your phone, tablet and computer, offline too.

- `hub/`: the `dashboard` command and the `dashboard-mcp` server (Python). They publish, list, update, organise and delete artifacts, and read and write their page data.
- `pwa/`: the app, served by GitHub Pages at https://askabalan.github.io/dashboards/. It reads your repository with a token that stays on the device.
- `skill/dashboard/`: the agent skill: how to publish and update artifacts, step by step, in any harness.
- `examples/`: artifacts to try.

## Start

1. Create an empty **private** repository for your artifacts, e.g. `my-dashboard`.
2. Install the tools: `uv tool install "git+https://github.com/ASKabalan/dashboards#subdirectory=hub"`.
3. `dashboard init --repo OWNER/my-dashboard`.
4. Publish an example: `dashboard publish examples/runtime-demo --folder Examples`.
5. Open the app, go to Settings, and give the repository and a fine-grained token limited to that repository, with Contents "Read and write".
6. For agents: copy or link `skill/dashboard` into the harness's skills folder, and register the MCP server, whose command is `dashboard-mcp` over stdio.

`hub/src/dashboard_hub/guide/` documents the page contract, the page runtime, the theme tokens and the layout of the data repository. `dashboard guide TOPIC` prints the same pages.

## How it works

- Each artifact is a folder `artifacts/<slug>/` of the data repository. A version is a commit.
- The command publishes through a local clone, in one push, whatever the number of files.
- The app lists the repository's files in one request, which returns 304 when nothing changed. It caches each file by its git blob id, and a service worker serves the files to the page, from the device when possible.
- Pages talk to the app with `postMessage` through `runtime/hub.js`: page data, the user, the address, the theme.

KaTeX (MIT licence) is included in `hub/src/dashboard_hub/vendor/katex/` for Markdown documents.
