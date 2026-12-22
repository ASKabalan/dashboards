# dashboards

An artifact hub that any agent can publish to: web pages, documents, dashboards, code-diff pages, study guides and media. They are kept in your own private GitHub repository, and an app shows them on your phone, tablet and computer, offline too.

- `hub/`: the `dashboard` command and the `dashboard-mcp` server (Python). They publish, list, update, organise and delete artifacts, and read and write their page data.
- `pwa/`: the app, served at https://askabalan.github.io/dashboards/. It reads your repository with a token that stays on the device.
- `skill/dashboard/`: the agent skill: how to publish and update artifacts, step by step, in any harness.
- `examples/`: artifacts to try.

## 1. Set up the hub: you, in a terminal, once

```bash
uv tool install "git+https://github.com/ASKabalan/dashboards#subdirectory=hub"   # the dashboard and dashboard-mcp commands
dashboard init --repo OWNER/my-dashboard --create                               # makes the private repository and its first commit
```

Leave out `--create` if the private repository exists already. To try it, publish an example from a clone of this repository: `dashboard publish examples/runtime-demo --folder Examples`.

## 2. Open the app: you, on each device

1. Open https://askabalan.github.io/dashboards/ in Chrome. To get an app icon, install it from Chrome's menu.
2. Make a fine-grained token at [github.com/settings/personal-access-tokens](https://github.com/settings/personal-access-tokens): Repository access "Only select repositories" with your hub repository only, and in Repository permissions, Contents set to "Read and write".
3. In the app's Settings, give the repository (`OWNER/my-dashboard`), the branch (`main`) and the token. The token stays on the device.

## 3. Give it to your agents: you, in a terminal, once per machine

Agents need the `dashboard` command from step 1, and the `/dashboard` skill, which tells them how to publish and update artifacts. The MCP server is optional: without it, agents run the `dashboard` command, which prints JSON.

Get the skill:

```bash
git clone https://github.com/ASKabalan/dashboards.git ~/.dashboards
```

**Claude Code**

```bash
mkdir -p ~/.claude/skills
ln -s ~/.dashboards/skill/dashboard ~/.claude/skills/dashboard
claude mcp add --scope user dashboard -- "$(command -v dashboard-mcp)"
```

**opencode**

```bash
mkdir -p ~/.config/opencode/skills
ln -s ~/.dashboards/skill/dashboard ~/.config/opencode/skills/dashboard
```

Then add the server to `~/.config/opencode/opencode.json`, next to the keys already there. If opencode does not find `dashboard-mcp`, give its full path, as printed by `command -v dashboard-mcp`.

```json
"mcp": {"servers": {"dashboard": {"type": "local", "command": ["dashboard-mcp"]}}}
```

**Other harnesses**: put `~/.dashboards/skill/dashboard` in the harness's skills folder, or tell the agent to read `~/.dashboards/skill/dashboard/SKILL.md`. If the harness speaks MCP, register a server over stdio whose command is `dashboard-mcp`.

To update later: `git -C ~/.dashboards pull`, then `uv tool upgrade dashboard-hub`.

## 4. Use it: you, talking to an agent

- "Publish this report to the dashboard, in Research/Transforms."
- "/dashboard spherical-backbones: fix the title and add a table of timings."
- "Move the transform notes to Archive and tag them s2fft."
- "Read the comments on spherical-backbones and answer them."

The agent follows the skill: it checks the page, publishes it, and gives you its link. Every artifact has a slug, its permanent name, which you use to ask for changes later.

## How it works

- Each artifact is a folder `artifacts/<slug>/` of the data repository. A version is a commit.
- The command publishes through a local clone, in one push, whatever the number of files.
- The app lists the repository's files in one request, which returns 304 when nothing changed. It caches each file by its git blob id, and a service worker serves the files to the page, from the device when it can.
- Pages talk to the app with `postMessage` through `runtime/hub.js`: page data, the user, the address, the theme.
- `hub/src/dashboard_hub/guide/` documents the page contract, the page runtime, the theme tokens and the layout of the data repository. `dashboard guide TOPIC` prints the same pages.

KaTeX (MIT licence) is included in `hub/src/dashboard_hub/vendor/katex/` for Markdown documents.
Atrament (MIT licence) is included in `pwa/lib/atrament.js` to draw handwritten comments.
