"""The local clone of the private data repository: configuration, locking, pulling and pushing.

Every command that changes the hub takes the lock, pulls, changes files in the clone, then makes one commit
and pushes it. A push that GitHub rejects (someone else pushed first) is rebased and retried.
"""

import contextlib
import datetime
import fcntl
import json
import os
import pathlib
import subprocess

from mcp.server.mcpserver.exceptions import ToolError


class HubError(ToolError):
    """A failure the agent can act on. The message says what happened and what to run next.

    It is a ToolError so that the MCP server passes the message to the model; any other exception reaches
    the model as 'Error executing tool' only.
    """


CONFIG_PATH = pathlib.Path(os.environ.get("DASHBOARD_CONFIG", "~/.config/dashboard/config.json")).expanduser()
DEFAULT_VIEWER = "https://askabalan.github.io/dashboards/"
# what a fresh clone checks out: the hub settings, every artifact's metadata, page data and notes;
# an artifact's own files are added to the checkout only when a command needs them
SPARSE_BASE = ["/hub.json", "/README.md", "/artifacts/*/artifact.json", "/artifacts/*/db/", "/artifacts/*/notes/"]


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def load_config():
    if not CONFIG_PATH.exists():
        raise HubError(f"No hub is configured: {CONFIG_PATH} is missing. Run: dashboard init --repo OWNER/NAME")
    config = json.loads(CONFIG_PATH.read_text())
    config["clone"] = str(pathlib.Path(config["clone"]).expanduser())
    return config


def ensure_clone(config):
    """The clone of the data repository, made on first use: partial (blobs fetched on demand) and sparse."""
    clone = pathlib.Path(config["clone"])
    if (clone / ".git").exists():
        return clone
    clone.parent.mkdir(parents=True, exist_ok=True)
    made = subprocess.run(["git", "clone", "--quiet", "--filter=blob:none", "--sparse", "--branch", config["branch"],
                           config["remote"], str(clone)], capture_output=True, text=True)
    if made.returncode != 0:
        raise HubError(f"Cannot clone {config['remote']}: {made.stderr.strip()}")
    subprocess.run(["git", "-C", str(clone), "sparse-checkout", "set", "--no-cone", *SPARSE_BASE],
                   check=True, capture_output=True, text=True)
    return clone


@contextlib.contextmanager
def locked(clone):
    """One hub command at a time on this machine, whatever the agent or harness that runs it."""
    with open(clone / ".git" / "dashboard.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def pull(clone):
    pulled = subprocess.run(["git", "-C", str(clone), "pull", "--quiet", "--rebase"], capture_output=True, text=True)
    if pulled.returncode != 0:
        raise HubError(f"git pull failed in {clone}: {pulled.stderr.strip()}")


def include_artifact(clone, slug):
    """Add an artifact's own files to the sparse checkout, so they can be read or replaced."""
    subprocess.run(["git", "-C", str(clone), "sparse-checkout", "add", f"/artifacts/{slug}/"],
                   check=True, capture_output=True, text=True)


def commit_and_push(clone, config, paths, message):
    """Commit the given paths and push; return the new commit, or None when nothing changed."""
    subprocess.run(["git", "-C", str(clone), "add", "--sparse", "-A", "--", *paths], check=True, capture_output=True, text=True)
    unchanged = subprocess.run(["git", "-C", str(clone), "diff", "--cached", "--quiet"]).returncode == 0
    if unchanged:
        return None
    subprocess.run(["git", "-C", str(clone), "commit", "--quiet", "-m", message], check=True, capture_output=True, text=True)
    for attempt in range(3):
        pushed = subprocess.run(["git", "-C", str(clone), "push", "--quiet", "origin", f"HEAD:{config['branch']}"],
                                capture_output=True, text=True)
        if pushed.returncode == 0:
            return subprocess.run(["git", "-C", str(clone), "rev-parse", "HEAD"], check=True, capture_output=True,
                                  text=True).stdout.strip()
        pull(clone)
    raise HubError(f"GitHub rejected the push three times: {pushed.stderr.strip()}. The commit is kept in {clone}; "
                   "run the same command again later.")


def artifact_version(clone, slug):
    """The last commit that changed the artifact's own files; its metadata, page data, assets and notes do not
    count."""
    return subprocess.run(["git", "-C", str(clone), "log", "-1", "--format=%H", "--", f"artifacts/{slug}",
                           f":(exclude)artifacts/{slug}/artifact.json", f":(exclude)artifacts/{slug}/db",
                           f":(exclude)artifacts/{slug}/assets", f":(exclude)artifacts/{slug}/notes"],
                          check=True, capture_output=True, text=True).stdout.strip() or None
