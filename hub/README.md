# dashboard-hub

Publish agent-made artifacts (HTML pages, documents, dashboards, code-diff pages, study guides, media) to a private GitHub repository, and read them back. The `dashboard` command and the `dashboard-mcp` server (stdio) do the same things, so any agent harness can use either.

```
uv tool install "git+https://github.com/ASKabalan/dashboards#subdirectory=hub"
dashboard init --repo OWNER/my-dashboard
dashboard publish page/ --folder Research --tag spherical
dashboard list
dashboard guide page
```

Every command prints JSON. `dashboard --help` lists the commands, and `dashboard guide` lists the reference pages: how to write a page for the hub, the page runtime, the theme tokens, and the layout of the data repository.
