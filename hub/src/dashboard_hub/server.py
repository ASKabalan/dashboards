"""The hub's MCP server over stdio: the dashboard commands as tools, for any harness that speaks MCP."""

import json

from mcp.server import MCPServer
from mcp.server.mcpserver import Image
from mcp.types import ToolAnnotations

from dashboard_hub import artifacts

server = MCPServer(
    "dashboard",
    instructions=(
        "The hub keeps artifacts (HTML pages, documents, dashboards, code-diff pages, study guides, media) in the "
        "user's private GitHub repository, and shows them in an app on their phone, tablet and computer. Publish "
        "with publish; read guide('page') before writing a page for it. To change an artifact, call get_artifact "
        "first: run its 'update' command when it has one, otherwise pull_artifact, edit, and publish with the "
        "returned version as base_version. Every artifact has a slug, its id. The user comments on artifacts in "
        "the app: read the comments with notes_list, answer with notes_reply, and notes_resolve once one is dealt "
        "with. A handwritten comment comes as an image: store what it says with notes_transcribe."
    ),
)


def notes_list(slug: str, status: str = "open") -> list:
    """List the comments the user left on an artifact in the hub app, one thread per comment with its replies.

    status: 'open' (the default), 'resolved' or 'all'. The threads come first, as JSON: [{id, status, created, anchor,
    entries}]. anchor is the element of the page `path` that the comment is on, {type: 'CssSelector', value, text, tag,
    path, tree}: value is its CSS selector, text the start of its text (empty for an image or a chart), tag its tag
    name; an image also has alt, its description, and file, its path in the artifact. entries are the comment and its
    replies, {id, author, at, text}, oldest first; an entry changed in the app has edited (when), and a comment deleted
    in the app while its replies stay has deleted (when) and no text. Then each handwritten entry that has no transcript
    yet comes as an image, after a line that names its thread and entry: read it, and store what it says with
    notes_transcribe, so that later readers get the text. Answer with notes_reply; notes_resolve once it is dealt with.
    """
    threads = artifacts.notes_list(slug, status)
    content = [json.dumps(threads, ensure_ascii=False)]
    for thread in threads:
        for entry in thread["entries"]:
            if entry.get("image") and not entry.get("transcript"):
                content += [f"Handwriting of entry {entry['id']} in thread {thread['id']}:", Image(path=entry["image"])]
    return content


server.add_tool(artifacts.publish, annotations=ToolAnnotations(destructiveHint=False, openWorldHint=True))
server.add_tool(artifacts.check, annotations=ToolAnnotations(readOnlyHint=True))
server.add_tool(artifacts.list_artifacts, annotations=ToolAnnotations(readOnlyHint=True))
server.add_tool(artifacts.get_artifact, annotations=ToolAnnotations(readOnlyHint=True))
server.add_tool(artifacts.pull_artifact, annotations=ToolAnnotations(readOnlyHint=True))
server.add_tool(artifacts.organize, annotations=ToolAnnotations(destructiveHint=False, idempotentHint=True))
server.add_tool(artifacts.delete_artifact, annotations=ToolAnnotations(destructiveHint=True))
server.add_tool(artifacts.db_list, annotations=ToolAnnotations(readOnlyHint=True))
server.add_tool(artifacts.db_get, annotations=ToolAnnotations(readOnlyHint=True))
server.add_tool(artifacts.db_set, annotations=ToolAnnotations(destructiveHint=True, idempotentHint=True))
server.add_tool(artifacts.db_delete, annotations=ToolAnnotations(destructiveHint=True, idempotentHint=True))
server.add_tool(notes_list, annotations=ToolAnnotations(readOnlyHint=True))
server.add_tool(artifacts.notes_reply, annotations=ToolAnnotations(destructiveHint=False))
server.add_tool(artifacts.notes_resolve, annotations=ToolAnnotations(destructiveHint=False, idempotentHint=True))
server.add_tool(artifacts.notes_transcribe, annotations=ToolAnnotations(destructiveHint=False, idempotentHint=True))
server.add_tool(artifacts.guide, annotations=ToolAnnotations(readOnlyHint=True))


def main():
    server.run("stdio")


if __name__ == "__main__":
    main()
