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

## Distribution on larryagent.net

The plugin is registered in the larryagent.net CMS as slug `github` (repo `yujeeloo-hue/larry-github-plugin`, ref `main`, author `YouYeeOpenSource`).

- Admin record / API: `GET https://larryagent.net/api/v1/plugins/github` (Bearer key from `~/.config/larryagent/cms.key`, scopes `plugins:read`/`plugins:write`).
- Public catalog: `GET https://larryagent.net/api/public/plugins` (card on `https://larryagent.net/plugins/`).
- Cloud build (via `yujeeloo-hue/LarryAgent/.github/workflows/plugin-release.yml`): `POST https://larryagent.net/api/admin/plugins/github/build` with `{ "publish": true }`; it packs with the universal packer, uploads `plugin-github-v<version>` to `yujeeloo-hue/LarryAgent-Releases` and calls `POST /api/v1/plugins/github/release`.
- Bumping the release: change `version` in `plugin.json`, commit and push `main`, then trigger the build again (re-running the same version fails unless the zip bytes are identical).
- v0.1.0: `https://github.com/yujeeloo-hue/LarryAgent-Releases/releases/download/plugin-github-v0.1.0/github-0.1.0.zip`, 60,656 bytes, sha256 `97a6067d610342544d8096dc47b09a2309b7f39bbeec763018a9bb7244abbb47`, commit `c2516ee`.
- v0.1.1: `…/plugin-github-v0.1.1/github-0.1.1.zip`, 60,744 bytes, sha256 `7c4fa4bfc93844308979ab54bb6712de2e9a479b26955a62dff3a072467095a2`, commit `28fa652` (round Octocat badge logo + symlinked-entrypoint fix).
- v0.1.2: `…/plugin-github-v0.1.2/github-0.1.2.zip`, 60,692 bytes, sha256 `a665fd92dd4eaad3150b51b74dcb2286b9e2cddba989df843417c7ae26b17ce5`, commit `f94b148` (inset white disc, no clipPath → no pale rim on dark tiles).
- Logo asset: `assets/logo.svg` = transparent 256 canvas, white base circle r=100.5 + unclipped `#24292f` GitHub mark scaled to 216/256 (84%), no baked tile / no `rx`, no `prefers-color-scheme` flip.

## Install mechanics

Larry Agent extracts the archive into a stage directory, validates the manifests and assets,
resolves the logo/dock icons to data URIs, and launches `src/server.mjs` as a stdio MCP server
with `PLUGIN_ROOT` and `PLUGIN_DATA` set.

## Credentials

Nothing secret is bundled. GitHub tokens live only in the plugin's `${PLUGIN_DATA}` JSON store
(`auth.json`, written atomically). A GitHub OAuth App Client ID is either entered by the user in
the pane (persisted only after GitHub accepts the device-code request) or supplied through the
host environment `GITHUB_OAUTH_CLIENT_ID` — never committed to the repository.
