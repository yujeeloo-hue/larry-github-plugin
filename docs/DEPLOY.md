# DEPLOY — Build, Packaging & Installation

## Requirements

- Node.js `>= 20.0.0` (zero external runtime dependencies)
- Larry Agent with Third Pane MCP Apps support

## Build & Verify

```bash
npm run check       # Validate manifests, icons, pane invariants and the secret scan
npm test            # Unit tests (node:test) + MCP stdio server tests
npm run pack        # Produces dist/github-0.1.0.zip (runs check first)
npm run smoke:zip   # Extracts the zip to a temp dir and drives the packaged MCP server over stdio
```

`npm run verify:archive` additionally loads the packed zip through Larry Agent's own bundle
loader — it needs a Larry Agent checkout (esbuild + adm-zip from its `node_modules`):

```bash
LARRY_AGENT_REPO=/path/to/LarryAgent npm run verify:archive
```

## Install

- **Development link**: Larry Agent → Tools & Plugins → Plugins → Install → Link Local Folder (Dev) → select the workspace folder.
- **Packaged**: `npm run pack` → install `dist/github-0.1.0.zip` via Tools & Plugins → Install → ZIP / .plugin / .larryplugin.

The archive holds a single top-level `github/` folder with the runtime bundle only
(`plugin.json`, `la-plugin.json`, `mcp_config.json`, `package.json`, `src/`, `ui/`, `assets/`).
`scripts/`, `tests/`, `demos/` and `docs/` are never packaged; `dist/` and `.data/` are git-ignored.

## Install mechanics

Larry Agent extracts the archive into a stage directory, validates the manifests and assets,
resolves the logo/dock icons to data URIs, and launches `src/server.mjs` as a stdio MCP server
with `PLUGIN_ROOT` and `PLUGIN_DATA` set.

## Credentials

Nothing secret is bundled. GitHub tokens live only in the plugin's `${PLUGIN_DATA}` JSON store
(`auth.json`, written atomically). A GitHub OAuth App Client ID is either entered by the user in
the pane (persisted only after GitHub accepts the device-code request) or supplied through the
host environment `GITHUB_OAUTH_CLIENT_ID` — never committed to the repository.
