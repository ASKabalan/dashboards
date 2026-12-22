"""The hub's MCP server over stdio: the dashboard commands as tools, for any harness that speaks MCP."""

from mcp.server import MCPServer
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
        "with."
    ),
)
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
server.add_tool(artifacts.notes_list, annotations=ToolAnnotations(readOnlyHint=True))
server.add_tool(artifacts.notes_reply, annotations=ToolAnnotations(destructiveHint=False))
server.add_tool(artifacts.notes_resolve, annotations=ToolAnnotations(destructiveHint=False, idempotentHint=True))
server.add_tool(artifacts.guide, annotations=ToolAnnotations(readOnlyHint=True))


def main():
    server.run("stdio")


if __name__ == "__main__":
    main()
