"""The dashboard command end to end, against a bare repository on disk standing in for GitHub."""

import asyncio
import base64
import json
import os
import pathlib
import subprocess
import sys

import pytest

from dashboard_hub import repo, server

# a PNG of one pixel, standing in for a handwritten note
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC")


def run_dashboard(env, *args, expect_error=False):
    """Run the dashboard command and return its JSON output (or text, for guide)."""
    done = subprocess.run([sys.executable, "-m", "dashboard_hub.cli", *args], env=env, capture_output=True, text=True)
    assert done.returncode == (1 if expect_error else 0), done.stdout + done.stderr
    return json.loads(done.stdout) if done.stdout.lstrip().startswith(("{", "[")) else done.stdout


@pytest.fixture
def hub_env(tmp_path):
    remote = tmp_path / "remote.git"
    subprocess.run(["git", "init", "--quiet", "--bare", "-b", "main", str(remote)], check=True)
    subprocess.run(["git", "-C", str(remote), "config", "uploadpack.allowFilter", "true"], check=True)
    subprocess.run(["git", "-C", str(remote), "config", "uploadpack.allowAnySHA1InWant", "true"], check=True)
    env = dict(os.environ, DASHBOARD_CONFIG=str(tmp_path / "config.json"), GIT_AUTHOR_NAME="Test",
               GIT_AUTHOR_EMAIL="test@example.org", GIT_COMMITTER_NAME="Test", GIT_COMMITTER_EMAIL="test@example.org")
    started = run_dashboard(env, "init", "--repo", "someone/hub", "--remote", f"file://{remote}",
                            "--clone", str(tmp_path / "clone"))
    assert started["started"] is True
    return env, tmp_path


def test_publish_update_organise_and_page_data(hub_env):
    env, tmp = hub_env
    page = tmp / "page"
    (page / "figures").mkdir(parents=True)
    (page / "index.html").write_text('<!DOCTYPE html><title>Spherical backbones</title>'
                                     '<script src="app.js"></script><img src="figures/a.png">')
    (page / "app.js").write_text("console.log(1)")
    (page / "figures" / "a.png").write_bytes(b"png")

    first = run_dashboard(env, "publish", str(page), "--folder", "Research", "--source-update", "/redo it")
    assert first["slug"] == "spherical-backbones"
    assert first["files"] == 3 and first["changed"] is True and first["warnings"] == []

    exists = run_dashboard(env, "publish", str(page), expect_error=True)
    assert "exists" in exists["error"] and first["version"] in exists["error"]

    same = run_dashboard(env, "publish", str(page), "--slug", "spherical-backbones", "--base-version",
                         first["version"][:12])
    assert same["changed"] is False and same["version"] == first["version"]

    (page / "app.js").write_text("console.log(2)")
    second = run_dashboard(env, "publish", str(page), "--slug", "spherical-backbones", "--base-version",
                           first["version"])
    assert second["changed"] is True and second["version"] != first["version"]
    stale = run_dashboard(env, "publish", str(page), "--slug", "spherical-backbones", "--base-version",
                          first["version"], expect_error=True)
    assert "changed since" in stale["error"]

    moved = run_dashboard(env, "organize", "spherical-backbones", "--folder", "Research/Spherical", "--add-tag",
                          "s2fft", "--pin")
    assert moved == {"slug": "spherical-backbones", "folder": "Research/Spherical", "title": "Spherical backbones",
                     "tags": ["s2fft"], "pinned": True, "archived": False}

    run_dashboard(env, "db", "set", "spherical-backbones", "comments", "c-1", "--json", '{"body": "first"}')
    run_dashboard(env, "db", "set", "spherical-backbones", "comments", "c-2", "--json", '{"body": "second"}')
    run_dashboard(env, "db", "delete", "spherical-backbones", "comments", "c-2")
    assert run_dashboard(env, "db", "list", "spherical-backbones", "comments") == [{"id": "c-1",
                                                                                   "data": {"body": "first"}}]

    synced = tmp / "synced"
    (synced / "db" / "comments").mkdir(parents=True)
    (synced / "assets" / "traces").mkdir(parents=True)
    (synced / "db" / "comments" / "c-3.json").write_text('{"body": "third"}')
    (synced / "assets" / "traces" / "run.out.txt").write_text("step 1\n")
    written = run_dashboard(env, "write", "spherical-backbones", str(synced), "--delete", "db/comments/c-1.json",
                            "--message", "Data spherical-backbones: sync")
    assert written["written"] == 2 and written["deleted"] == 1

    got = run_dashboard(env, "get", "spherical-backbones")
    assert got["version"] == second["version"], "organising, page data and assets do not make a new version"
    assert sorted(got["files"]) == ["app.js", "figures/a.png", "index.html"]
    assert got["db"] == {"comments": 1} and got["assets"] == 1 and got["update"] == "/redo it"
    assert got["artifact"]["folder"] == "Research/Spherical" and got["artifact"]["source"] == {"update": "/redo it"}

    (page / "app.js").write_text("console.log(3)")
    third = run_dashboard(env, "publish", str(page), "--slug", "spherical-backbones", "--base-version",
                          second["version"])
    assert third["changed"] is True
    assert run_dashboard(env, "get", "spherical-backbones")["assets"] == 1, "a new version keeps the assets"

    pulled = run_dashboard(env, "pull", "spherical-backbones", str(tmp / "pulled"))
    assert pulled["version"] == third["version"]
    assert sorted(str(p.relative_to(tmp / "pulled")) for p in (tmp / "pulled").rglob("*") if p.is_file()) == [
        "app.js", "figures/a.png", "index.html"]

    listed = run_dashboard(env, "list", "--folder", "Research", "--query", "spherical s2fft")
    assert [a["slug"] for a in listed] == ["spherical-backbones"]

    run_dashboard(env, "delete", "spherical-backbones", "--yes")
    assert run_dashboard(env, "list") == []


def test_comment_threads(hub_env, monkeypatch):
    env, tmp = hub_env
    page = tmp / "rings"
    page.mkdir()
    (page / "index.html").write_text("<!DOCTYPE html><title>Ring lengths</title><p>Classic Gaussian rings.</p>")
    run_dashboard(env, "publish", str(page))
    # a thread as the app writes it: a comment on an element of the page
    thread = {"id": "20261222T150000-ab12cd", "status": "open", "created": "2026-12-22T15:00:00Z",
              "anchor": {"type": "CssSelector", "value": "body > p", "text": "Classic Gaussian rings.", "tag": "p",
                         "path": "index.html", "tree": "0" * 40},
              "entries": [{"id": "e1", "author": "Wassim", "at": "2026-12-22T15:00:00Z", "text": "Cite the paper"}]}
    (tmp / "app" / "notes").mkdir(parents=True)
    (tmp / "app" / "notes" / f"{thread['id']}.json").write_text(json.dumps(thread))
    run_dashboard(env, "write", "ring-lengths", str(tmp / "app"), "--message", "Comment ring-lengths: Cite the paper")
    listed = run_dashboard(env, "notes", "list", "ring-lengths")
    assert [t["id"] for t in listed] == [thread["id"]] and listed[0]["anchor"]["value"] == "body > p"
    assert run_dashboard(env, "get", "ring-lengths")["notes"] == 1

    run_dashboard(env, "notes", "reply", "ring-lengths", thread["id"], "--text", "Cited in the caption.",
                  "--author", "Claude Code")
    assert run_dashboard(env, "notes", "resolve", "ring-lengths", thread["id"])["status"] == "resolved"
    assert run_dashboard(env, "notes", "list", "ring-lengths") == [], "only open threads by default"
    [done] = run_dashboard(env, "notes", "list", "ring-lengths", "--status", "all")
    assert done["status"] == "resolved" and done["anchor"] == thread["anchor"]
    assert [(e["author"], e["text"]) for e in done["entries"]] == [("Wassim", "Cite the paper"),
                                                                     ("Claude Code", "Cited in the caption.")]

    missing = run_dashboard(env, "notes", "reply", "ring-lengths", "no-such-thread", "--text", "x", "--author", "a",
                            expect_error=True)
    assert "no comment thread" in missing["error"]

    # a handwritten comment on an image, as the app writes it: the thread, and the note's PNG and strokes beside it
    drawn = {"id": "20261222T160000-ef34ab", "status": "open", "created": "2026-12-22T16:00:00Z",
             "anchor": {"type": "CssSelector", "value": "body > img", "text": "", "tag": "img", "alt": "Ring length per latitude",
                        "file": "img/rings.png", "path": "index.html", "tree": "0" * 40},
             "entries": [{"id": "e2", "author": "Wassim", "at": "2026-12-22T16:00:00Z", "text": "",
                          "ink": {"png": "notes/20261222T160000-ef34ab/e2.png", "strokes": "notes/20261222T160000-ef34ab/e2.json",
                                  "paper": "lines"}}]}
    (tmp / "drawn" / "notes" / drawn["id"]).mkdir(parents=True)
    (tmp / "drawn" / "notes" / drawn["id"] / "e2.png").write_bytes(PNG)
    (tmp / "drawn" / "notes" / drawn["id"] / "e2.json").write_text('{"width": 600, "height": 300, "paper": "lines", "strokes": []}')
    (tmp / "drawn" / "notes" / f"{drawn['id']}.json").write_text(json.dumps(drawn))
    run_dashboard(env, "write", "ring-lengths", str(tmp / "drawn"), "--message", "Comment ring-lengths: handwritten note")
    assert run_dashboard(env, "get", "ring-lengths")["notes"] == 2, "the note's files are not threads"
    [listed] = run_dashboard(env, "notes", "list", "ring-lengths")
    assert listed["anchor"]["alt"] == "Ring length per latitude" and listed["anchor"]["file"] == "img/rings.png"
    assert pathlib.Path(listed["entries"][0]["image"]).read_bytes() == PNG

    # the MCP tool: the threads as JSON, then each handwritten entry without a transcript as an image, named first
    monkeypatch.setattr(repo, "CONFIG_PATH", pathlib.Path(env["DASHBOARD_CONFIG"]))
    result = asyncio.run(server.server.call_tool("notes_list", {"slug": "ring-lengths"}))
    assert [block.type for block in result.content] == ["text", "text", "image"]
    assert result.content[1].text == f"Handwriting of entry e2 in thread {drawn['id']}:"
    assert base64.b64decode(result.content[2].data) == PNG

    run_dashboard(env, "notes", "transcribe", "ring-lengths", drawn["id"], "e2", "--text", "Label the rings")
    [read] = run_dashboard(env, "notes", "list", "ring-lengths")
    assert read["entries"][0]["transcript"] == "Label the rings"
    result = asyncio.run(server.server.call_tool("notes_list", {"slug": "ring-lengths"}))
    assert [block.type for block in result.content] == ["text"], "a transcribed note comes as text only"
    typed = run_dashboard(env, "notes", "transcribe", "ring-lengths", thread["id"], "e1", "--text", "x", expect_error=True)
    assert "no handwritten entry" in typed["error"]


def test_markdown_document_and_checks(hub_env):
    env, tmp = hub_env
    (tmp / "notes.md").write_text("# Transform notes\n\nEuler: $e^{i\\pi}+1=0$.\n\n```python\nx = 1\n```\n\n"
                                  "![plot](plot.png)\n")
    (tmp / "plot.png").write_bytes(b"png")
    document = run_dashboard(env, "publish", str(tmp / "notes.md"))
    assert document["slug"] == "transform-notes" and document["kind"] == "document"
    assert document["folder"] == "" and json.loads((tmp / "clone" / "hub.json").read_text())["folders"] == [], \
        "without a folder, an artifact goes to the top level, which is not a folder of hub.json"
    pulled = tmp / "pulled-document"
    run_dashboard(env, "pull", "transform-notes", str(pulled))
    page = (pulled / "index.html").read_text()
    assert 'class="arithmatex"' in page and 'class="highlight"' in page and "<title>Transform notes</title>" in page
    assert (pulled / "vendor" / "katex" / "katex.min.js").exists() and (pulled / "plot.png").exists()

    broken = tmp / "broken"
    broken.mkdir()
    (broken / "index.html").write_text('<script src="missing.js"></script><link rel="stylesheet" '
                                       'href="https://example.org/a.css"><img src="/logo.png">')
    checked = run_dashboard(env, "check", str(broken))
    assert checked["ok"] is False
    assert checked["errors"] == ["index.html loads missing.js, which is not in the folder"]
    assert len(checked["warnings"]) == 2

    refused = run_dashboard(env, "publish", str(broken), "--no-vendor", expect_error=True)
    assert refused["error"].startswith("Not published")
    assert "Topics: page, private-repo, runtime, tokens" in run_dashboard(env, "guide")
