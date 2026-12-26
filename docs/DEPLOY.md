# DEPLOY — Build, Packaging & Installation

## Requirements

- Node.js `>= 20.0.0` (zero external runtime dependencies)
- Larry Agent with Third Pane MCP Apps support

## Build & Verify

```bash
npm run check       # Validate manifests, icons, pane invariants and the secret scan
npm test            # Unit tests (node:test) + MCP stdio server tests
npm run pack        # Produces dist/github-<version>.zip (runs check first)
npm run smoke:zip   # Extracts the zip to a temp dir and drives the packaged MCP server over stdio
```

`npm run verify:archive` additionally loads the packed zip through Larry Agent's own bundle
loader — it needs a Larry Agent checkout (esbuild + adm-zip from its `node_modules`):

```bash
LARRY_AGENT_REPO=/path/to/LarryAgent npm run verify:archive
```

## Install

- **Development link**: Larry Agent → Tools & Plugins → Plugins → Install → Link Local Folder (Dev) → select the workspace folder.
- **Packaged**: `npm run pack` → install `dist/github-<version>.zip` via Tools & Plugins → Install → ZIP / .plugin / .larryplugin.

The archive holds a single top-level `github/` folder with the runtime bundle only
(`plugin.json`, `la-plugin.json`, `mcp_config.json`, `package.json`, `src/`, `ui/`, `assets/`).
`scripts/`, `tests/`, `demos/` and `docs/` are never packaged; `dist/` and `.data/` are git-ignored.

## Distribution on larryagent.net

The plugin is registered in the larryagent.net CMS as slug `github` (repo `yujeeloo-hue/larry-github-plugin`, ref `main`, author `YouYeeOpenSource`).

- Admin record / API: `GET https://larryagent.net/api/v1/plugins/github` (Bearer key from `~/.config/larryagent/cms.key`, scopes `plugins:read`/`plugins:write`).
- Public catalog: `GET https://larryagent.net/api/public/plugins` (card on `https://larryagent.net/plugins/`).
- Icon endpoint: `https://larryagent.net/api/public/plugins/github/icon` — serves the SVG from `assets/logo.svg` as uploaded; verify the served sha256 matches the repo file after a release.
- Cloud build (via `yujeeloo-hue/LarryAgent/.github/workflows/plugin-release.yml`): `POST https://larryagent.net/api/admin/plugins/github/build` with `{ "publish": true }`; it packs with the universal packer, uploads `plugin-github-v<version>` to `yujeeloo-hue/LarryAgent-Releases` and calls `POST /api/v1/plugins/github/release`.
- Bumping the release: change `version` in `plugin.json` (also `package.json` and `PLUGIN_VERSION` in `src/server.mjs`), commit and push `main`, then dispatch the cloud build with `publish: true`.
- v0.1.3: `https://github.com/yujeeloo-hue/LarryAgent-Releases/releases/download/plugin-github-v0.1.3/github-0.1.3.zip`, 60,563 bytes, sha256 `84af870845f1e1c61988794d20947a89a609edf914a2d48c28676842fb021e43`, commit `99143a8` (full-bleed `r=128` Octocat disc, icon sha256 `c2ad811f4d1d42a85688df9f6646dd57947cd027f6f0dbd6a2d9ecac41743166`).
- v0.1.4: `https://github.com/yujeeloo-hue/LarryAgent-Releases/releases/download/plugin-github-v0.1.4/github-0.1.4.zip`, 60,587 bytes, sha256 `30d597783b2a7a9a8ffe79bb63d37232138d953888e0978cab12a8dc8d61bbc3`, commit `0c546e1` (43/46 inset Octocat disc for 2–3px plugin-frame gap, icon sha256 `0576a637fe3368df29c6ed81f524f21ba2b859307a41bcec54efe9155c909b6d`).
- Post-release verification: load `https://larryagent.net/plugins/` in headless Chrome (light + dark), crop the `github` card tile and confirm the icon fills the tile; check the served icon sha256.
- LarryAgent source-snapshot commits can drop `.github/workflows/plugin-release.yml` — restore it from the CMS template (`renderPluginWorkflow`) if the build dispatch is rejected.

## Credentials (locations only)

- CMS API key: `~/.config/larryagent/cms.key`
- GitHub PAT for the releases repo: stored in the local keychain (never in this repo).
