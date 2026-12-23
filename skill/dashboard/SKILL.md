---
name: dashboard
description: Publish HTML pages, Markdown documents, dashboards, figures and videos to the user's artifact hub (their private GitHub repository, shown by the Dashboard app on their phone, tablet and computer, offline too), and update, organise or read the artifacts already there. Use when the user types /dashboard, asks to publish, share or put on the dashboard or hub a page, report, document, figure or video, names an artifact by its slug, or asks to change, move, tag, pin, archive or delete an artifact, or to read its comments or data.
---

# Dashboard: the artifact hub

The hub keeps each artifact in a folder of the user's private GitHub repository. The Dashboard app shows them on every device. Each artifact has a **slug**: its permanent id, lowercase words joined by dashes, e.g. `spherical-backbones`.

Two interfaces do the same things:
- the `dashboard` command, which prints JSON;
- the MCP server `dashboard`, whose tools have the same names (`publish`, `check`, `list_artifacts`, `get_artifact`, `pull_artifact`, `organize`, `delete_artifact`, `db_list`, `db_get`, `db_set`, `db_delete`, `notes_list`, `notes_reply`, `notes_resolve`, `notes_transcribe`, `guide`).

Use whichever your harness offers. The steps below show the command.

Keep scratch files in `~/.cache/skills/dashboard/`.

## 0. Check the hub is there

Run `dashboard list`.
- It prints a list (maybe empty): go on.
- It prints `{"error": "No hub is configured ..."}`: do section 7 (Setup), then come back.
- `dashboard: command not found`: do section 7.

## 1. Publish something new

1. Make the source.
   - A page: a folder with `index.html` at its top, and every file it uses inside the folder, loaded by relative paths. Before writing the page, read `references/page.md`. If the page keeps state (comments, ticks, form entries), also read `references/runtime.md`.
   - A Markdown document, one `.html` page, or one media file (`.mp4`, `.png`, `.svg`, `.pdf`, ...): use the file as it is.
2. Check a folder or page: `dashboard check SOURCE`.
   - `"ok": false`: fix every item in `errors`, then check again.
   - Warnings about files loaded from the network need nothing: publish downloads them.
3. Publish:
   ```
   dashboard publish SOURCE --folder "FOLDER" --tag TAG --description "ONE SENTENCE"
   ```
   - `--slug SLUG` only when the user named one; otherwise it is made from the title.
   - `--folder`: nested with `/`, e.g. `Research/Spherical`. Run `dashboard list` to see the folders in use. When you cannot tell, leave it out: the artifact goes to the top level.
   - When a skill made the artifact and can rebuild it, add `--source-skill SKILL --source-update "COMMAND"`, e.g. `--source-update "/code-diff update SLUG"`.
   - Add `--harness NAME --model MODEL` when you know them, e.g. `--harness opencode --model mistral/mistral-5-flash`.
4. Read the JSON printed.
   - `"error"`: do what the message says, then publish again.
   - `"warnings"`: tell the user about each one in a short sentence.
   - Give the user the `url` and the `slug`. Do not paste the page into the chat.

## 2. Update an artifact: `/dashboard SLUG [what to change]`

1. `dashboard get SLUG`. Note `version`, `update`, and the artifact's `title`.
2. If `artifact.source.update` exists, the artifact is rebuilt by that command: run it, with the change the user asked for. Stop here.
3. Otherwise copy its files: `dashboard pull SLUG ~/.cache/skills/dashboard/SLUG` (the folder must be new or empty).
4. Make the change in that folder.
   - An artifact published from one Markdown file or one media file keeps that file beside `index.html` (e.g. `note.md`, `figure.png`). Change or replace that file, and leave `index.html` as it is: step 6 builds it again.
5. `dashboard check ~/.cache/skills/dashboard/SLUG`, and fix every error.
6. `dashboard publish ~/.cache/skills/dashboard/SLUG --slug SLUG --base-version VERSION`, with the VERSION of step 1. The new version keeps the folder, tags and description of the artifact.
   - For an artifact published from one Markdown or media file, publish that file, with the title of step 1: `dashboard publish ~/.cache/skills/dashboard/SLUG/note.md --slug SLUG --base-version VERSION --title "TITLE"`. Without `--title`, the title becomes the first heading of the Markdown file or the name of the media file.
7. If the error says the artifact changed since VERSION, someone published in between: start again from step 1, and redo the change on the new files.

Never publish over an artifact without `--base-version`, and never use a version you did not read in step 1.

## 3. Organise

- Move, rename, tag, pin or archive:
  ```
  dashboard organize SLUG --folder "Research/Spherical" --title "New title" --add-tag s2fft --pin
  ```
  Other flags: `--tag T` (replaces all tags, repeat for several), `--remove-tag T`, `--unpin`, `--archive`, `--unarchive`, `--description "..."`. The files and the version stay as they are.
- Delete only when the user asked for a deletion: `dashboard delete SLUG --yes`. In every other case, archive.
- Find an artifact: `dashboard list --query "WORDS"`, or `--folder F`, `--tag T`, `--kind KIND`, `--archived`.

## 4. Read or write page data

Pages keep data as JSON documents in collections, e.g. the `comments` of a code-diff page.

1. `dashboard get SLUG`: `db` lists the collections and their document counts.
2. `dashboard db list SLUG COLLECTION` prints `[{"id": ..., "data": {...}}, ...]`.
3. To write a document, read it first with `dashboard db get SLUG COLLECTION DOC`, then write the whole document back with your change:
   ```
   dashboard db set SLUG COLLECTION DOC --json '{"body": "...", "resolved": true}'
   ```
   `db set` replaces the whole document. For long JSON, write it to a file and pass `--file PATH`.
4. `dashboard db delete SLUG COLLECTION DOC` removes one document.

## 5. Read and answer comments

The user comments on an artifact in the app, on an element of a page: a paragraph, a figure, a chart or any other block. A page's own comments (e.g. a code-diff page's `comments` collection) are page data: section 4.

1. `dashboard notes list SLUG` prints the open threads: `[{"id", "status", "anchor", "entries"}]`. `anchor` is the element commented on, in the page `anchor.path`: `anchor.value` is its CSS selector, `anchor.text` the start of its text (empty for an image or a chart; an image has `anchor.alt`, its description, and `anchor.file`, its file). `entries` are the comment and its replies, oldest first. `--status all` lists the resolved ones too.
2. A handwritten entry has `image`, the path of its PNG on this machine. When it has no `transcript`, open the image, read the handwriting, and store it, so that later readers get the text:
   ```
   dashboard notes transcribe SLUG THREAD ENTRY --text "..."
   ```
   The MCP tool `notes_list` sends these images with the threads.
3. Do what the comment asks, usually by changing the page and publishing a new version (section 2).
4. Answer in the thread with what you did:
   ```
   dashboard notes reply SLUG THREAD --text "..." --author "HARNESS (MODEL)"
   ```
5. Once the comment is dealt with: `dashboard notes resolve SLUG THREAD`.

## 6. Reference pages

`references/` holds:
- `page.md`: how to write a page that works in the hub;
- `runtime.md`: `hub.use("db")` and the rest of the page runtime;
- `tokens.md`: the theme colours and fonts;
- `private-repo.md`: the data repository's layout.

`dashboard guide TOPIC` prints the same pages.

## 7. Setup (once per machine)

1. Install the tools: `uv tool install "git+https://github.com/ASKabalan/dashboards#subdirectory=hub"`. Check: `dashboard --help` prints the commands.
2. Ask the user for the repository: OWNER/NAME of a private GitHub repository for the hub. If they have none, offer to create one.
3. `dashboard init --repo OWNER/NAME`, with `--create` to make the repository with `gh` first. Check: `"started"` or `"repo"` in the output, and no `"error"`.
4. Tell the user to open the app at `https://askabalan.github.io/dashboards/`, go to Settings, and give the repository and a fine-grained token: access to this repository only, with Contents "Read and write". `references/private-repo.md` step 4 has the details.

## Rules

- The hub is private, but never publish secrets: tokens, passwords, keys, `.env` files.
- One artifact per page or document. Republish the same slug for a new version; do not make a copy.
- Archive rather than delete, unless the user said delete.
