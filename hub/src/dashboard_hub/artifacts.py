"""Artifacts in the hub: publish, list, read, organise and delete them, and read and write their page data.

An artifact is the folder artifacts/<slug>/ of the data repository: artifact.json (its metadata), the files of
the page (index.html and everything it loads, by relative paths), db/<collection>/<doc>.json (page data,
written by the page or by an agent), assets/ (files written after publishing, such as a job's traces) and
notes/ (the comment threads the user leaves on it in the app, which agents answer).

Each public function is also an MCP tool: its docstring is the tool's description.
"""

import hashlib
import html
import json
import os
import pathlib
import re
import secrets
import shutil
import subprocess
import tempfile
import urllib.parse
import urllib.request

import markdown
from pygments.formatters import HtmlFormatter

from dashboard_hub.repo import (CONFIG_PATH, DEFAULT_VIEWER, HubError, artifact_version, commit_and_push,
                                ensure_clone, include_artifact, load_config, locked, now_iso, pull)

PACKAGE = pathlib.Path(__file__).parent
MEDIA = {".mp4": "video", ".webm": "video", ".mov": "video", ".png": "image", ".jpg": "image", ".jpeg": "image",
         ".gif": "image", ".svg": "image", ".webp": "image", ".pdf": "pdf"}
KINDS = ("page", "document", "dashboard", "code-diff", "study-guide", "media")
KEEP = {"db", "assets", "notes", "artifact.json"}
WARN_BYTES, MAX_BYTES = 50 * 2**20, 100 * 2**20
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,79}")
VERSION = re.compile(r"[0-9a-f]{7,40}")
DOC_ID = re.compile(r"[A-Za-z0-9._-]{1,128}")
# tags whose src/href the page loads; <a href> is navigation and is left alone
LOADING_TAG = re.compile(r"<(script|img|source|video|audio|link)\b[^>]*>", flags=re.I)
LOADED_URL = re.compile(r"""\b(?:src|href)\s*=\s*["']([^"']+)["']""", flags=re.I)
LINK_REL = re.compile(r"""\brel\s*=\s*["']?([^"'>]+)""", flags=re.I)
LOADING_RELS = {"stylesheet", "icon", "preload", "modulepreload", "apple-touch-icon", "artifact-thumbnail"}
CSS_URL = re.compile(r"""url\(\s*["']?([^"')]+)["']?\s*\)""")


def vendor_external_files(stage):
    """Download what the pages in stage load from other sites into stage/vendor/ and point the pages there.

    Returns warnings for the files that could not be fetched; those pages keep loading them from the network.
    """
    warnings, fetched = [], {}
    for page in sorted(p for p in stage.rglob("*") if p.suffix.lower() in (".html", ".htm")):
        text = page.read_text(errors="replace")
        urls = []
        for tag in LOADING_TAG.finditer(text):
            rel = LINK_REL.search(tag.group(0))
            if tag.group(1).lower() == "link" and not (rel and LOADING_RELS & set(rel.group(1).lower().split())):
                continue
            found = LOADED_URL.search(tag.group(0))
            if found and found.group(1).startswith(("http://", "https://", "//")):
                urls.append(found.group(1))
        for url in dict.fromkeys(urls):
            absolute = html.unescape("https:" + url if url.startswith("//") else url)
            if absolute not in fetched:
                parts = urllib.parse.urlsplit(absolute)
                name = parts.path.strip("/") or "index"
                if parts.query:
                    name += "-" + hashlib.sha1(parts.query.encode()).hexdigest()[:8]
                local = stage / "vendor" / parts.netloc / name
                try:
                    request = urllib.request.Request(absolute, headers={"User-Agent": "dashboard-hub"})
                    with urllib.request.urlopen(request, timeout=30) as response:
                        data, content_type = response.read(), response.headers.get("Content-Type", "")
                except OSError as error:
                    warnings.append(f"{page.relative_to(stage)} loads {absolute}, which could not be fetched "
                                    f"({error}); it will need the network")
                    continue
                if "text/css" in content_type and local.suffix != ".css":
                    local = local.with_name(local.name + ".css")
                local.parent.mkdir(parents=True, exist_ok=True)
                if local.suffix == ".css":
                    # fonts and images the stylesheet loads, one level deep
                    css = data.decode("utf-8", errors="replace")
                    for ref in dict.fromkeys(CSS_URL.findall(css)):
                        if ref.startswith(("data:", "#")):
                            continue
                        asset_url = urllib.parse.urljoin(absolute, ref)
                        asset_parts = urllib.parse.urlsplit(asset_url)
                        asset = stage / "vendor" / asset_parts.netloc / (asset_parts.path.strip("/") or "index")
                        try:
                            request = urllib.request.Request(asset_url, headers={"User-Agent": "dashboard-hub"})
                            with urllib.request.urlopen(request, timeout=30) as response:
                                asset_data = response.read()
                        except OSError as error:
                            warnings.append(f"{absolute} loads {asset_url}, which could not be fetched ({error})")
                            continue
                        asset.parent.mkdir(parents=True, exist_ok=True)
                        asset.write_bytes(asset_data)
                        css = css.replace(ref, os.path.relpath(asset, local.parent))
                    data = css.encode()
                local.write_bytes(data)
                fetched[absolute] = local
            local_ref = os.path.relpath(fetched[absolute], page.parent)
            text = text.replace(f'"{url}"', f'"{local_ref}"').replace(f"'{url}'", f"'{local_ref}'")
        page.write_text(text)
    return warnings


def check_artifact_files(stage):
    """Problems in an artifact folder before it is published: (errors, warnings, number of files, bytes)."""
    errors, warnings = [], []
    if not (stage / "index.html").exists():
        errors.append("index.html is missing: the folder needs an index.html at its top level")
    files = [p for p in stage.rglob("*") if p.is_file()]
    total = sum(p.stat().st_size for p in files)
    for p in files:
        size = p.stat().st_size
        if size > MAX_BYTES:
            errors.append(f"{p.relative_to(stage)} is {size / 2**20:.0f} MiB; GitHub refuses files above 100 MiB")
        elif size > WARN_BYTES:
            warnings.append(f"{p.relative_to(stage)} is {size / 2**20:.0f} MiB; GitHub warns above 50 MiB")
    for page in (p for p in stage.rglob("*") if p.suffix.lower() in (".html", ".htm")):
        text = page.read_text(errors="replace")
        for tag in LOADING_TAG.finditer(text):
            rel = LINK_REL.search(tag.group(0))
            if tag.group(1).lower() == "link" and not (rel and LOADING_RELS & set(rel.group(1).lower().split())):
                continue
            found = LOADED_URL.search(tag.group(0))
            if not found:
                continue
            url = found.group(1)
            if url.startswith(("http://", "https://", "//")):
                warnings.append(f"{page.relative_to(stage)} loads {url} from the network: it will not work offline")
            elif url.startswith("/"):
                warnings.append(f"{page.relative_to(stage)} loads {url} by an absolute path, which points outside "
                                f"the artifact in the hub: use a path relative to the page")
            elif not url.startswith(("data:", "blob:", "#", "mailto:", "javascript:")):
                path = urllib.parse.unquote(html.unescape(url).split("#")[0].split("?")[0])
                # a part that index.html fetches and inserts into itself loads files by paths from the top
                if not (page.parent / path).resolve().exists() and not (stage / path).resolve().exists():
                    errors.append(f"{page.relative_to(stage)} loads {url}, which is not in the folder")
    return errors, warnings, len(files), total


def publish(source: str, slug: str | None = None, title: str | None = None, description: str | None = None,
            kind: str | None = None, folder: str | None = None, tags: list[str] | None = None,
            base_version: str | None = None, runtime: list[str] | None = None, source_skill: str | None = None,
            source_update: str | None = None, harness: str | None = None, model: str | None = None,
            vendor_files: bool = True) -> dict:
    """Publish an artifact to the hub, or a new version of one.

    source: path to a folder with index.html at its top (and every file it loads, by relative paths), to one
    .html page, to one .md document (rendered with math, tables and code highlighting) or to one media file
    (.mp4, .webm, .mov, .png, .jpg, .gif, .svg, .webp, .pdf).
    slug: the artifact's id, lowercase words joined by dashes (e.g. spherical-backbones); made from the title
    when left out. To replace an artifact that exists, give its slug and base_version, the version that
    get_artifact or the last publish returned; a stale base_version is refused so that no change is lost.
    title, description: shown in the gallery; the title defaults to the page's <title> or the first heading.
    kind: page, document, dashboard, code-diff, study-guide or media (guessed when left out).
    folder: gallery folder, nested with '/', e.g. 'Research/Spherical'. New artifacts go to the top level.
    tags: replaces the artifact's tags.
    runtime: ['dash'] for a page written for the dash runtime; every page gets the hub runtime.
    source_skill, source_update: the skill that made it and the command that rebuilds it (e.g.
    '/jobs compute-jobs'), so that any agent can update it later. harness, model: who made it.
    vendor_files: download what the pages load from other sites into vendor/, so they work offline.
    Returns slug, version, changed, url, files, bytes and warnings.
    """
    source = pathlib.Path(source).expanduser().resolve()
    if not source.exists():
        raise HubError(f"{source} does not exist")
    if kind is not None and kind not in KINDS:
        raise HubError(f"kind must be one of {', '.join(KINDS)}")
    if slug is not None and not SLUG.fullmatch(slug):
        raise HubError(f"slug {slug!r} must be lowercase letters, digits and dashes, at most 80")
    if base_version is not None and not VERSION.fullmatch(base_version):
        raise HubError(f"base_version {base_version!r} is not a commit id (7 to 40 hexadecimal characters)")
    config = load_config()
    clone = ensure_clone(config)
    with tempfile.TemporaryDirectory() as tmp:
        stage = pathlib.Path(tmp) / "stage"
        suffix = source.suffix.lower()
        if source.is_dir():
            shutil.copytree(source, stage, ignore=lambda visited, names: [
                n for n in names if n in (".git", "__pycache__", ".DS_Store")
                or (pathlib.Path(visited) == source and n in KEEP)])
            guessed_kind = "page"
        elif suffix in (".html", ".htm"):
            stage.mkdir()
            shutil.copy2(source, stage / "index.html")
            guessed_kind = "page"
        elif suffix == ".md":
            stage.mkdir()
            text = source.read_text()
            heading = re.search(r"^#\s+(.+)$", text, flags=re.M)
            title = title or (heading.group(1).strip() if heading else source.stem.replace("-", " "))
            body = markdown.markdown(
                text, extensions=["tables", "toc", "attr_list", "def_list", "footnotes", "pymdownx.arithmatex",
                                  "pymdownx.superfences", "pymdownx.highlight", "pymdownx.tasklist"],
                extension_configs={"pymdownx.arithmatex": {"generic": True}})
            page = (PACKAGE / "templates" / "document.html").read_text()
            page = page.replace("{{pygments_light}}", HtmlFormatter(style="friendly").get_style_defs(".highlight"))
            page = page.replace("{{pygments_dark}}", HtmlFormatter(style="github-dark").get_style_defs(
                "[data-theme=dark] .highlight"))
            page = page.replace("{{pygments_auto}}", HtmlFormatter(style="github-dark").get_style_defs(
                ":root:not([data-theme]) .highlight"))
            page = page.replace("{{title}}", html.escape(title)).replace("{{body}}", body)
            (stage / "index.html").write_text(page)
            shutil.copytree(PACKAGE / "vendor" / "katex", stage / "vendor" / "katex")
            shutil.copy2(source, stage / source.name)
            # images and other files the document points to by relative paths
            for ref in re.findall(r"""\b(?:src|href)="([^"#?:]+)\"""", body):
                local = (source.parent / urllib.parse.unquote(ref)).resolve()
                if local.is_file() and source.parent in local.parents:
                    (stage / urllib.parse.unquote(ref)).parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(local, stage / urllib.parse.unquote(ref))
            guessed_kind = "document"
        elif suffix in MEDIA:
            stage.mkdir()
            shutil.copy2(source, stage / source.name)
            title = title or source.stem.replace("-", " ").replace("_", " ")
            name = html.escape(urllib.parse.quote(source.name))
            player = {"video": f'<video controls playsinline src="{name}"></video>',
                      "image": f'<img src="{name}" alt="{html.escape(title)}">',
                      "pdf": f'<object data="{name}" type="application/pdf"><p>This browser does not show PDF '
                             f'files inline: use Download.</p></object>'}[MEDIA[suffix]]
            page = (PACKAGE / "templates" / "media.html").read_text().replace("{{title}}", html.escape(title))
            (stage / "index.html").write_text(page.replace("{{file}}", name).replace("{{player}}", player))
            guessed_kind = "media"
        else:
            raise HubError(f"Cannot publish {source.name}: give a folder with index.html, an .html page, a .md "
                           f"document or a media file ({', '.join(sorted(MEDIA))})")
        warnings = vendor_external_files(stage) if vendor_files else []
        errors, check_warnings, file_count, total = check_artifact_files(stage)
        if errors:
            raise HubError("Not published: " + "; ".join(errors))
        warnings += check_warnings
        entry_text = (stage / "index.html").read_text(errors="replace")
        thumb_link = re.search(r"""<link[^>]*rel=["']artifact-thumbnail["'][^>]*href=["']([^"']+)["']""", entry_text)
        thumbnail = {"light": thumb_link.group(1) if thumb_link else "thumb.png" if (stage / "thumb.png").exists()
                     else None, "dark": "thumb-dark.png" if (stage / "thumb-dark.png").exists() else None}
        page_title = re.search(r"<title>(.*?)</title>", entry_text, flags=re.S | re.I)
        title = title or (html.unescape(page_title.group(1).strip()) if page_title else None) or source.stem
        with locked(clone):
            pull(clone)
            slug = slug or re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:60].strip("-") or "artifact"
            target = clone / "artifacts" / slug
            include_artifact(clone, slug)
            previous = artifact_version(clone, slug) if (target / "artifact.json").exists() else None
            if previous is not None:
                if base_version is None:
                    raise HubError(f"An artifact with slug {slug} exists (version {previous}). To replace its "
                                   f"files, publish again with base_version {previous}; for a new artifact, give "
                                   f"another slug.")
                if not previous.startswith(base_version):
                    raise HubError(f"{slug} changed since version {base_version}; it is now at {previous}. Pull it "
                                   f"again (pull_artifact), redo your change there, and publish with base_version "
                                   f"{previous}.")
                meta = json.loads((target / "artifact.json").read_text())
                for entry in target.iterdir():
                    if entry.name not in KEEP:
                        shutil.rmtree(entry) if entry.is_dir() else entry.unlink()
            else:
                meta = {"slug": slug, "created": now_iso(), "folder": "", "tags": [], "pinned": False,
                        "archived": False}
            shutil.copytree(stage, target, dirs_exist_ok=True)
            files_changed = subprocess.run(
                ["git", "-C", str(clone), "status", "--porcelain", "--", f"artifacts/{slug}",
                 f":(exclude)artifacts/{slug}/artifact.json", f":(exclude)artifacts/{slug}/db",
                 f":(exclude)artifacts/{slug}/assets", f":(exclude)artifacts/{slug}/notes"],
                check=True, capture_output=True, text=True).stdout.strip() != ""
            meta.update({
                "title": title,
                "description": description if description is not None else meta.get("description", ""),
                "kind": kind or meta.get("kind") or guessed_kind,
                "folder": folder or meta["folder"],
                "tags": sorted(set(tags)) if tags is not None else meta["tags"],
                "updated": now_iso() if files_changed else meta.get("updated", now_iso()),
                "entry": "index.html",
                "thumbnail": thumbnail if thumbnail["light"] or thumbnail["dark"] else None,
                "runtime": sorted(set(["hub"] + (runtime or []))),
                "source": {k: v for k, v in {"skill": source_skill, "update": source_update, "harness": harness,
                                             "model": model}.items() if v} or meta.get("source", {}),
            })
            (target / "artifact.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n")
            hub = json.loads((clone / "hub.json").read_text())
            if meta["folder"] and meta["folder"] not in hub["folders"]:
                hub["folders"] = sorted(hub["folders"] + [meta["folder"]])
                (clone / "hub.json").write_text(json.dumps(hub, indent=2, ensure_ascii=False) + "\n")
            commit_and_push(clone, config, [f"artifacts/{slug}", "hub.json"],
                            f"{'Update' if previous else 'Publish'} {slug}: {title}")
            version = artifact_version(clone, slug)
    return {"slug": slug, "version": version, "changed": version != previous, "url": f"{config['viewer']}#/a/{slug}",
            "title": title, "folder": meta["folder"], "kind": meta["kind"], "files": file_count, "bytes": total,
            "warnings": warnings}


def check(source: str) -> dict:
    """Check a folder or an .html page before publishing it, without changing anything.

    Lists errors (index.html missing, a file the page loads is missing, a file above 100 MiB) and warnings
    (files loaded from the network or by absolute paths, files above 50 MiB).
    """
    source = pathlib.Path(source).expanduser().resolve()
    if not source.exists():
        raise HubError(f"{source} does not exist")
    with tempfile.TemporaryDirectory() as tmp:
        stage = pathlib.Path(tmp) / "stage"
        if source.is_dir():
            shutil.copytree(source, stage, ignore=shutil.ignore_patterns(".git", "__pycache__"))
        else:
            stage.mkdir()
            shutil.copy2(source, stage / "index.html")
        errors, warnings, file_count, total = check_artifact_files(stage)
    return {"ok": not errors, "errors": errors, "warnings": warnings, "files": file_count, "bytes": total,
            "note": "publish downloads the files loaded from other sites into vendor/ unless told not to"}


def vendor_folder(folder: str) -> dict:
    """Download what a folder's pages load from other sites into its vendor/ folder, in place."""
    folder = pathlib.Path(folder).expanduser().resolve()
    return {"folder": str(folder), "warnings": vendor_external_files(folder)}


def list_artifacts(folder: str | None = None, tag: str | None = None, kind: str | None = None,
                   query: str | None = None, include_archived: bool = False) -> list:
    """List the hub's artifacts, most recently updated first.

    folder: only this folder and the folders inside it. tag, kind: only artifacts with this tag or kind.
    query: words to find in the slug, title, description or tags. include_archived: also list archived ones.
    Each entry has slug, title, kind, folder, tags, pinned, updated, update_with (the command that rebuilds
    it, when known) and url.
    """
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        metas = [json.loads(p.read_text()) for p in (clone / "artifacts").glob("*/artifact.json")]
    out = []
    for m in sorted(metas, key=lambda m: m.get("updated", ""), reverse=True):
        haystack = " ".join([m["slug"], m["title"], m.get("description", ""), " ".join(m.get("tags", []))]).lower()
        if ((include_archived or not m.get("archived")) and (kind is None or m.get("kind") == kind)
                and (folder is None or m["folder"] == folder or m["folder"].startswith(folder + "/"))
                and (tag is None or tag in m.get("tags", []))
                and (query is None or all(word in haystack for word in query.lower().split()))):
            out.append({"slug": m["slug"], "title": m["title"], "kind": m.get("kind"), "folder": m["folder"],
                        "tags": m.get("tags", []), "pinned": m.get("pinned", False), "updated": m.get("updated"),
                        "update_with": m.get("source", {}).get("update"), "url": f"{config['viewer']}#/a/{m['slug']}"})
    return out


def get_artifact(slug: str) -> dict:
    """Read an artifact's metadata, version, file list and page-data collections, and how to update it.

    Returns artifact (its artifact.json), version (give it as base_version to publish a new version), url,
    files, db (collection: number of documents), assets and notes (numbers of files) and update: the command
    that rebuilds it.
    """
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        folder = clone / "artifacts" / slug
        if not (folder / "artifact.json").exists():
            raise HubError(f"There is no artifact {slug!r}. List them with list_artifacts.")
        meta = json.loads((folder / "artifact.json").read_text())
        listing = subprocess.run(["git", "-C", str(clone), "ls-tree", "-r", "--name-only", "HEAD", "--",
                                  f"artifacts/{slug}/"], check=True, capture_output=True, text=True).stdout.splitlines()
        files = [path[len(f"artifacts/{slug}/"):] for path in listing
                 if path[len(f"artifacts/{slug}/"):].split("/")[0] not in KEEP]
        db = ({c.name: len(list(c.glob("*.json"))) for c in sorted((folder / "db").iterdir()) if c.is_dir()}
              if (folder / "db").exists() else {})
        notes = len(list((folder / "notes").glob("*.json"))) if (folder / "notes").exists() else 0
        assets = sum(1 for path in listing if path.startswith(f"artifacts/{slug}/assets/"))
        version = artifact_version(clone, slug)
    return {"artifact": meta, "version": version, "url": f"{config['viewer']}#/a/{slug}", "files": files,
            "db": db, "assets": assets, "notes": notes,
            "update": meta.get("source", {}).get("update") or f"pull_artifact {slug} into a folder, edit it, then "
                                                               f"publish it with slug {slug} and base_version {version}"}


def pull_artifact(slug: str, dest: str) -> dict:
    """Copy an artifact's files (not its page data, assets or notes) into dest, a new or empty folder, to edit them.

    Then publish dest with the same slug and the returned version as base_version.
    """
    dest = pathlib.Path(dest).expanduser().resolve()
    if dest.exists() and any(dest.iterdir()):
        raise HubError(f"{dest} is not empty: give a new or empty folder")
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        folder = clone / "artifacts" / slug
        if not (folder / "artifact.json").exists():
            raise HubError(f"There is no artifact {slug!r}. List them with list_artifacts.")
        include_artifact(clone, slug)
        shutil.copytree(folder, dest, dirs_exist_ok=True,
                        ignore=lambda visited, names: [n for n in names if pathlib.Path(visited) == folder and n in KEEP])
        version = artifact_version(clone, slug)
    return {"slug": slug, "version": version, "dir": str(dest),
            "files": sum(1 for p in dest.rglob("*") if p.is_file()),
            "next": f"edit the files in {dest}, then publish {dest} with slug {slug} and base_version {version}"}


def organize(slug: str, folder: str | None = None, title: str | None = None, description: str | None = None,
             tags: list[str] | None = None, add_tags: list[str] | None = None, remove_tags: list[str] | None = None,
             pinned: bool | None = None, archived: bool | None = None) -> dict:
    """Move, rename, tag, pin or archive an artifact. Its files and version do not change.

    folder: nested with '/', e.g. 'Research/Spherical'; '' moves it to the top level. tags replaces all tags;
    add_tags and remove_tags change some. Leave out what should stay as it is.
    """
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        path = clone / "artifacts" / slug / "artifact.json"
        if not path.exists():
            raise HubError(f"There is no artifact {slug!r}. List them with list_artifacts.")
        meta = json.loads(path.read_text())
        new_tags = set(tags) if tags is not None else set(meta.get("tags", []))
        meta["tags"] = sorted((new_tags | set(add_tags or [])) - set(remove_tags or []))
        meta.update({k: v for k, v in {"folder": folder, "title": title, "description": description,
                                       "pinned": pinned, "archived": archived}.items() if v is not None})
        path.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n")
        hub = json.loads((clone / "hub.json").read_text())
        if meta["folder"] and meta["folder"] not in hub["folders"]:
            hub["folders"] = sorted(hub["folders"] + [meta["folder"]])
            (clone / "hub.json").write_text(json.dumps(hub, indent=2, ensure_ascii=False) + "\n")
        commit_and_push(clone, config, [f"artifacts/{slug}/artifact.json", "hub.json"], f"Organise {slug}")
    return {"slug": slug, "folder": meta["folder"], "title": meta["title"], "tags": meta["tags"],
            "pinned": meta.get("pinned", False), "archived": meta.get("archived", False)}


def delete_artifact(slug: str) -> dict:
    """Delete an artifact from the hub. Only when the user asked for it: archive it otherwise (organize).

    Its files stay in the git history of the data repository.
    """
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        if not (clone / "artifacts" / slug / "artifact.json").exists():
            raise HubError(f"There is no artifact {slug!r}. List them with list_artifacts.")
        include_artifact(clone, slug)
        shutil.rmtree(clone / "artifacts" / slug)
        commit = commit_and_push(clone, config, [f"artifacts/{slug}"], f"Delete {slug}")
    return {"slug": slug, "deleted": True, "commit": commit,
            "note": "the files stay in the git history of the data repository"}


def db_list(slug: str, collection: str) -> list:
    """List the documents of one page-data collection of an artifact (e.g. a code-diff page's 'comments').

    Returns [{id, data}]. get_artifact lists an artifact's collections.
    """
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        folder = clone / "artifacts" / slug / "db" / collection
        return [{"id": p.stem, "data": json.loads(p.read_text())} for p in sorted(folder.glob("*.json"))]


def db_get(slug: str, collection: str, doc: str) -> dict:
    """Read one page-data document of an artifact. Returns {id, data}."""
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        path = clone / "artifacts" / slug / "db" / collection / f"{doc}.json"
        if not path.exists():
            raise HubError(f"{slug} has no document {collection}/{doc}. List them with db_list.")
        return {"id": doc, "data": json.loads(path.read_text())}


def db_set(slug: str, collection: str, doc: str, data: dict) -> dict:
    """Write one page-data document of an artifact, replacing it whole. The page shows it at its next sync.

    collection and doc: letters, digits, '.', '_' and '-'. data: a JSON object.
    """
    if not DOC_ID.fullmatch(collection) or not DOC_ID.fullmatch(doc):
        raise HubError("collection and doc are letters, digits, '.', '_' and '-' (at most 128)")
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        if not (clone / "artifacts" / slug / "artifact.json").exists():
            raise HubError(f"There is no artifact {slug!r}. List them with list_artifacts.")
        path = clone / "artifacts" / slug / "db" / collection / f"{doc}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        commit = commit_and_push(clone, config, [str(path.relative_to(clone))], f"Data {slug}: {collection}/{doc}")
    return {"slug": slug, "collection": collection, "doc": doc, "commit": commit}


def db_delete(slug: str, collection: str, doc: str) -> dict:
    """Delete one page-data document of an artifact."""
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        path = clone / "artifacts" / slug / "db" / collection / f"{doc}.json"
        if not path.exists():
            raise HubError(f"{slug} has no document {collection}/{doc}. List them with db_list.")
        path.unlink()
        commit = commit_and_push(clone, config, [str(path.relative_to(clone))],
                                 f"Data {slug}: delete {collection}/{doc}")
    return {"slug": slug, "collection": collection, "doc": doc, "deleted": True, "commit": commit}


def notes_list(slug: str, status: str = "open") -> list:
    """List the comments the user left on an artifact in the hub app, one thread per comment with its replies.

    status: 'open' (the default), 'resolved' or 'all'. Returns [{id, status, created, anchor, entries}]: anchor is
    the element of the page `path` that the comment is on, {type: 'CssSelector', value, text, tag, path, tree}: value
    is its CSS selector, text the start of its text (empty for an image or a chart), tag its tag name; an image also
    has alt, its description, and file, its path in the artifact. entries are the comment and its replies,
    {id, author, at, text}, oldest first; an entry changed in the app has edited (when), and a comment deleted in the
    app while its replies stay has deleted (when) and no text. A handwritten entry also has ink, its files, and image,
    the path of its PNG on this machine (null until the app has sent it): read the handwriting there, unless the entry
    has a transcript already, and store it with notes_transcribe. Answer with notes_reply; notes_resolve once it is
    dealt with.
    """
    if status not in ("open", "resolved", "all"):
        raise HubError("status is 'open', 'resolved' or 'all'")
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        folder = clone / "artifacts" / slug
        if not (folder / "artifact.json").exists():
            raise HubError(f"There is no artifact {slug!r}. List them with list_artifacts.")
        threads = [json.loads(p.read_text()) for p in sorted((folder / "notes").glob("*.json"))]
    notes = (folder / "notes").resolve()
    for thread in threads:
        for entry in thread.get("entries", []):
            if entry.get("ink"):
                png = (folder / str(entry["ink"].get("png", ""))).resolve()
                entry["image"] = str(png) if png.is_relative_to(notes) and png.is_file() else None
    return [t for t in threads if status == "all" or t.get("status", "open") == status]


def notes_reply(slug: str, thread: str, text: str, author: str) -> dict:
    """Answer a comment thread of an artifact; the user reads the reply in the app's Comments panel.

    thread: the thread's id, from notes_list. author: who answers, e.g. 'Claude Code' or 'opencode (GLM 5.4)'.
    """
    if not DOC_ID.fullmatch(thread):
        raise HubError("thread is the id of a thread from notes_list")
    if not text.strip() or not author.strip():
        raise HubError("text and author must not be empty")
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        path = clone / "artifacts" / slug / "notes" / f"{thread}.json"
        if not path.exists():
            raise HubError(f"{slug} has no comment thread {thread!r}. List them with notes_list.")
        data = json.loads(path.read_text())
        entry = {"id": secrets.token_hex(6), "author": author.strip(), "at": now_iso(), "text": text.strip()}
        data["entries"] = [*data.get("entries", []), entry]
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        commit = commit_and_push(clone, config, [str(path.relative_to(clone))], f"Comment {slug}: reply to {thread}")
    return {"slug": slug, "thread": thread, "entry": entry["id"], "commit": commit}


def notes_resolve(slug: str, thread: str, reopen: bool = False) -> dict:
    """Mark a comment thread of an artifact as resolved, once what it asks for is done; reopen=True reopens it."""
    if not DOC_ID.fullmatch(thread):
        raise HubError("thread is the id of a thread from notes_list")
    status = "open" if reopen else "resolved"
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        path = clone / "artifacts" / slug / "notes" / f"{thread}.json"
        if not path.exists():
            raise HubError(f"{slug} has no comment thread {thread!r}. List them with notes_list.")
        data = json.loads(path.read_text())
        data["status"] = status
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        commit = commit_and_push(clone, config, [str(path.relative_to(clone))],
                                 f"Comment {slug}: {'reopen' if reopen else 'resolve'} {thread}")
    return {"slug": slug, "thread": thread, "status": status, "commit": commit}


def notes_transcribe(slug: str, thread: str, entry: str, text: str) -> dict:
    """Store what a handwritten comment or reply says, read from its image (notes_list), as the entry's transcript.

    Later readers of the comments then get the text and need not read the image again. thread and entry: the ids from
    notes_list. text: the handwriting written out as it is, line by line; formulas in LaTeX between $ signs.
    """
    if not DOC_ID.fullmatch(thread) or not DOC_ID.fullmatch(entry):
        raise HubError("thread and entry are the ids of a thread and of one of its entries, from notes_list")
    if not text.strip():
        raise HubError("text must not be empty")
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        path = clone / "artifacts" / slug / "notes" / f"{thread}.json"
        if not path.exists():
            raise HubError(f"{slug} has no comment thread {thread!r}. List them with notes_list.")
        data = json.loads(path.read_text())
        written = [e for e in data.get("entries", []) if e.get("id") == entry and e.get("ink")]
        if not written:
            raise HubError(f"Thread {thread!r} has no handwritten entry {entry!r}. List them with notes_list.")
        written[0]["transcript"] = text.strip()
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        commit = commit_and_push(clone, config, [str(path.relative_to(clone))], f"Comment {slug}: transcribe {entry}")
    return {"slug": slug, "thread": thread, "entry": entry, "commit": commit}


def write_files(slug: str, source_dir: str, delete: list[str] | None = None, message: str | None = None) -> dict:
    """Copy a folder's tree over the artifact's folder and delete the given paths, in one commit.

    For scripts that keep an artifact up to date (the jobs sync): page data under db/<collection>/<doc>.json
    and files under assets/ (traces, plots), which the page links to as assets/<path>. Neither makes a new
    version of the page.
    """
    source_dir = pathlib.Path(source_dir).expanduser().resolve()
    if (source_dir / "artifact.json").exists():
        raise HubError("write_files does not change artifact.json: use organize")
    config = load_config()
    clone = ensure_clone(config)
    with locked(clone):
        pull(clone)
        target = clone / "artifacts" / slug
        if not (target / "artifact.json").exists():
            raise HubError(f"There is no artifact {slug!r}. Publish its page first.")
        include_artifact(clone, slug)
        shutil.copytree(source_dir, target, dirs_exist_ok=True)
        removed = 0
        for relative in delete or []:
            path = (target / relative).resolve()
            if target.resolve() not in path.parents:
                raise HubError(f"{relative} is outside the artifact")
            if path.is_dir():
                shutil.rmtree(path)
                removed += 1
            elif path.exists():
                path.unlink()
                removed += 1
        commit = commit_and_push(clone, config, [f"artifacts/{slug}"], message or f"Write {slug}")
    return {"slug": slug, "written": sum(1 for p in source_dir.rglob("*") if p.is_file()), "deleted": removed,
            "commit": commit}


def init_hub(repo: str, remote: str | None = None, viewer: str = DEFAULT_VIEWER, clone: str | None = None,
             create: bool = False) -> dict:
    """Point this machine at a private data repository, and give the repository its first commit if it is empty."""
    remote = remote or f"git@github.com:{repo}.git"
    clone = clone or f"~/.cache/dashboard/{repo.replace('/', '--')}"
    warnings = []
    if create:
        made = subprocess.run(["gh", "repo", "create", repo, "--private", "--description",
                               "Artifacts published with dashboard-hub"], capture_output=True, text=True)
        if made.returncode != 0:
            raise HubError(f"gh repo create failed: {made.stderr.strip()}")
    if remote.startswith("git@github.com:"):
        visibility = subprocess.run(["gh", "repo", "view", repo, "--json", "visibility", "-q", ".visibility"],
                                    capture_output=True, text=True)
        if visibility.stdout.strip() == "PUBLIC":
            warnings.append(f"{repo} is PUBLIC: everything published to it can be read by anyone")
    heads = subprocess.run(["git", "ls-remote", "--heads", remote], capture_output=True, text=True)
    if heads.returncode != 0:
        raise HubError(f"Cannot reach {remote}: {heads.stderr.strip()}")
    if not heads.stdout.strip():
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["git", "init", "--quiet", "-b", "main", tmp], check=True, capture_output=True)
            hub = {"version": 1, "title": "Dashboard", "folders": []}
            pathlib.Path(tmp, "hub.json").write_text(json.dumps(hub, indent=2) + "\n")
            shutil.copy2(PACKAGE / "guide" / "private-repo.md", pathlib.Path(tmp, "README.md"))
            subprocess.run(["git", "-C", tmp, "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", tmp, "commit", "--quiet", "-m", "Start the hub"], check=True,
                           capture_output=True)
            subprocess.run(["git", "-C", tmp, "push", "--quiet", remote, "main"], check=True, capture_output=True)
    config = {"repo": repo, "remote": remote, "branch": "main", "clone": clone, "viewer": viewer}
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(config, indent=2) + "\n")
    config["clone"] = str(pathlib.Path(clone).expanduser())
    ensure_clone(config)
    return {"repo": repo, "remote": remote, "clone": config["clone"], "viewer": viewer, "config": str(CONFIG_PATH),
            "started": not heads.stdout.strip(), "warnings": warnings}


def guide(topic: str | None = None) -> str:
    """Read the hub's reference pages. Without a topic, lists the topics.

    Topics: page (how to write a page that works in the hub, kinds, pen and touch), runtime (hub.use: page
    data, user, params; the dash runtime), tokens (theme colours and fonts), private-repo (the data
    repository's layout and how to create one).
    """
    topics = sorted(p.stem for p in (PACKAGE / "guide").glob("*.md"))
    if topic is None:
        return "Topics: " + ", ".join(topics) + ". Read one with guide(topic)."
    if topic not in topics:
        raise HubError(f"No guide topic {topic!r}; the topics are {', '.join(topics)}")
    return (PACKAGE / "guide" / f"{topic}.md").read_text()
