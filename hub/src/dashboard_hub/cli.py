"""The dashboard command: every hub operation, with JSON on stdout for agents and scripts.

On failure it prints {"error": "..."} and exits with status 1; the message says what to run next.
"""

import argparse
import json
import pathlib
import sys

from dashboard_hub import artifacts
from dashboard_hub.repo import DEFAULT_VIEWER, HubError


def main():
    parser = argparse.ArgumentParser(prog="dashboard", description="Publish artifacts to your hub and read them "
                                     "back. Every command prints JSON.")
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")

    p = commands.add_parser("init", help="point this machine at a private data repository, and start it if empty")
    p.add_argument("--repo", required=True, help="OWNER/NAME of the private repository")
    p.add_argument("--remote", help="git URL of the repository (default git@github.com:OWNER/NAME.git)")
    p.add_argument("--viewer", default=DEFAULT_VIEWER, help="address of the hub app")
    p.add_argument("--clone", help="where to keep the local clone (default ~/.cache/dashboard/OWNER--NAME)")
    p.add_argument("--create", action="store_true", help="create the private repository with gh first")

    p = commands.add_parser("publish", help="publish a folder, an .html page, a .md document or a media file")
    p.add_argument("source")
    p.add_argument("--slug", help="the artifact's id (default: made from the title)")
    p.add_argument("--title")
    p.add_argument("--description")
    p.add_argument("--kind", choices=artifacts.KINDS)
    p.add_argument("--folder", help="gallery folder, nested with '/'")
    p.add_argument("--tag", action="append", dest="tags", help="a tag (repeat for several); replaces the tags")
    p.add_argument("--base-version", help="the version you started from, to replace an artifact that exists")
    p.add_argument("--runtime", action="append", choices=["dash"], help="dash, for pages written for it")
    p.add_argument("--source-skill", help="the skill that made it")
    p.add_argument("--source-update", help="the command that rebuilds it, e.g. '/jobs compute-jobs'")
    p.add_argument("--harness", help="e.g. claude-code, opencode")
    p.add_argument("--model", help="e.g. mistral/mistral-5-flash")
    p.add_argument("--no-vendor", action="store_false", dest="vendor_files",
                   help="do not download what the pages load from other sites")

    p = commands.add_parser("check", help="check a folder or an .html page before publishing it")
    p.add_argument("source")

    p = commands.add_parser("vendor", help="download what a folder's pages load from other sites, in place")
    p.add_argument("folder")

    p = commands.add_parser("list", help="list the artifacts, most recently updated first")
    p.add_argument("--folder")
    p.add_argument("--tag")
    p.add_argument("--kind", choices=artifacts.KINDS)
    p.add_argument("--query", help="words to find in the slug, title, description or tags")
    p.add_argument("--archived", action="store_true", dest="include_archived", help="also list archived ones")

    p = commands.add_parser("get", help="an artifact's metadata, version, files and how to update it")
    p.add_argument("slug")

    p = commands.add_parser("pull", help="copy an artifact's files into a new or empty folder, to edit them")
    p.add_argument("slug")
    p.add_argument("dest")

    p = commands.add_parser("organize", help="move, rename, tag, pin or archive an artifact")
    p.add_argument("slug")
    p.add_argument("--folder", help="nested with '/'; '' moves it to the top level")
    p.add_argument("--title")
    p.add_argument("--description")
    p.add_argument("--tag", action="append", dest="tags", help="replaces all tags (repeat for several)")
    p.add_argument("--add-tag", action="append", dest="add_tags")
    p.add_argument("--remove-tag", action="append", dest="remove_tags")
    p.add_argument("--pin", action="store_const", const=True, dest="pinned")
    p.add_argument("--unpin", action="store_const", const=False, dest="pinned")
    p.add_argument("--archive", action="store_const", const=True, dest="archived")
    p.add_argument("--unarchive", action="store_const", const=False, dest="archived")

    p = commands.add_parser("delete", help="delete an artifact (it stays in the git history)")
    p.add_argument("slug")
    p.add_argument("--yes", action="store_true", required=True, help="confirm the deletion")

    p = commands.add_parser("db", help="read and write an artifact's page data")
    db_commands = p.add_subparsers(dest="db_command", required=True, metavar="DB_COMMAND")
    q = db_commands.add_parser("list", help="the documents of one collection")
    q.add_argument("slug")
    q.add_argument("collection")
    q = db_commands.add_parser("get", help="one document")
    q.add_argument("slug")
    q.add_argument("collection")
    q.add_argument("doc")
    q = db_commands.add_parser("set", help="write one document, replacing it whole")
    q.add_argument("slug")
    q.add_argument("collection")
    q.add_argument("doc")
    data = q.add_mutually_exclusive_group(required=True)
    data.add_argument("--json", help="the document, as a JSON object")
    data.add_argument("--file", help="a JSON file holding the document ('-' reads standard input)")
    q = db_commands.add_parser("delete", help="delete one document")
    q.add_argument("slug")
    q.add_argument("collection")
    q.add_argument("doc")

    p = commands.add_parser("notes", help="read and answer the comments the user left on an artifact in the app")
    notes_commands = p.add_subparsers(dest="notes_command", required=True, metavar="NOTES_COMMAND")
    q = notes_commands.add_parser("list", help="the comment threads, open ones by default")
    q.add_argument("slug")
    q.add_argument("--status", choices=["open", "resolved", "all"], default="open")
    q = notes_commands.add_parser("reply", help="answer a thread")
    q.add_argument("slug")
    q.add_argument("thread")
    q.add_argument("--text", required=True)
    q.add_argument("--author", required=True, help="who answers, e.g. 'Claude Code' or 'opencode (GLM 5.4)'")
    q = notes_commands.add_parser("resolve", help="mark a thread resolved, once what it asks for is done")
    q.add_argument("slug")
    q.add_argument("thread")
    q.add_argument("--reopen", action="store_true", help="reopen it instead")
    q = notes_commands.add_parser("transcribe", help="store what a handwritten entry says, read from its image")
    q.add_argument("slug")
    q.add_argument("thread")
    q.add_argument("entry")
    q.add_argument("--text", required=True, help="the handwriting written out; formulas in LaTeX between $ signs")

    p = commands.add_parser("write", help="copy a folder over an artifact's files and delete paths, in one commit")
    p.add_argument("slug")
    p.add_argument("source_dir")
    p.add_argument("--delete", action="append", help="a path inside the artifact to delete (repeat for several)")
    p.add_argument("--message", help="the commit message")

    p = commands.add_parser("guide", help="reference pages: page, runtime, tokens, private-repo")
    p.add_argument("topic", nargs="?")

    args = parser.parse_args()
    try:
        if args.command == "init":
            result = artifacts.init_hub(args.repo, args.remote, args.viewer, args.clone, args.create)
        elif args.command == "publish":
            result = artifacts.publish(args.source, args.slug, args.title, args.description, args.kind, args.folder,
                                       args.tags, args.base_version, args.runtime, args.source_skill,
                                       args.source_update, args.harness, args.model, args.vendor_files)
        elif args.command == "check":
            result = artifacts.check(args.source)
        elif args.command == "vendor":
            result = artifacts.vendor_folder(args.folder)
        elif args.command == "list":
            result = artifacts.list_artifacts(args.folder, args.tag, args.kind, args.query, args.include_archived)
        elif args.command == "get":
            result = artifacts.get_artifact(args.slug)
        elif args.command == "pull":
            result = artifacts.pull_artifact(args.slug, args.dest)
        elif args.command == "organize":
            result = artifacts.organize(args.slug, args.folder, args.title, args.description, args.tags,
                                        args.add_tags, args.remove_tags, args.pinned, args.archived)
        elif args.command == "delete":
            result = artifacts.delete_artifact(args.slug)
        elif args.command == "db" and args.db_command == "list":
            result = artifacts.db_list(args.slug, args.collection)
        elif args.command == "db" and args.db_command == "get":
            result = artifacts.db_get(args.slug, args.collection, args.doc)
        elif args.command == "db" and args.db_command == "set":
            text = args.json if args.json is not None else (
                sys.stdin.read() if args.file == "-" else pathlib.Path(args.file).read_text())
            result = artifacts.db_set(args.slug, args.collection, args.doc, json.loads(text))
        elif args.command == "db" and args.db_command == "delete":
            result = artifacts.db_delete(args.slug, args.collection, args.doc)
        elif args.command == "notes" and args.notes_command == "list":
            result = artifacts.notes_list(args.slug, args.status)
        elif args.command == "notes" and args.notes_command == "reply":
            result = artifacts.notes_reply(args.slug, args.thread, args.text, args.author)
        elif args.command == "notes" and args.notes_command == "resolve":
            result = artifacts.notes_resolve(args.slug, args.thread, args.reopen)
        elif args.command == "notes" and args.notes_command == "transcribe":
            result = artifacts.notes_transcribe(args.slug, args.thread, args.entry, args.text)
        elif args.command == "write":
            result = artifacts.write_files(args.slug, args.source_dir, args.delete, args.message)
        else:
            result = artifacts.guide(args.topic)
    except HubError as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        sys.exit(1)
    print(result if isinstance(result, str) else json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
