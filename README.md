# GitHub Plugin for Larry Agent

A zero-runtime-dependency Node.js ESM plugin that brings GitHub into **Larry Agent's Third Pane (`aux_pane`)** and exposes GitHub MCP tools to the AI assistant.

## Highlights

- **GitHub-Style Third Pane (`ui://github/pane.html`)**
  - Primer design tokens with Light & Dark themes that follow the host context, bilingual (`zh` / `en`) copy, and Octicons only (no external CDN, no remote fonts).
  - **Repositories**: search, visibility filter, sort, repository detail with language breakdown and attached Actions runners.
  - **Actions Runners**: org and repo scoped runners with online / offline / busy status, labels, runner group, version and the latest job, plus scope filter and summary tiles.
  - **Code Stats**: daily commit activity chart (UTC days), weekly additions / deletions chart (GitHub's stats API only exposes weekly line counts), language composition and contributor leaderboard over 30 days / 90 days / 6 months / 1 year, aggregated across the repositories you pick.
  - Real GitHub avatars (with an initials fallback) loaded through the host's strict MCP App CSP.
- **Two Sign-In Methods, Nothing Bundled**
  - **OAuth Device Flow** with your own OAuth App Client ID (entered in the pane, or supplied via the host environment `GITHUB_OAUTH_CLIENT_ID`). No client secret is involved.
  - **Personal Access Token** (classic or fine-grained), validated against `GET /user` before anything is stored.
- **Agent Tools (model-visible)**
  - `github_get_profile`, `github_list_repos`, `github_list_runners`, `github_get_code_stats`, `github_list_workflows`
- **App-Only Tools (pane)**
  - `panel_get_state`, `panel_get_runners`, `panel_get_repo_detail`, `panel_get_insights`, `panel_start_device_flow`, `panel_cancel_device_flow`, `panel_check_device`, `panel_sign_in_token`, `panel_sign_out`, `panel_set_client_id` — all marked `{ ui: { visibility: ["app"] } }`.

## Requirements

- **Node.js 22+** (zero external runtime npm dependencies)
- **Larry Agent** with Third Pane MCP Apps support
- A GitHub OAuth App with **Enable Device Flow** checked (for the one-click sign-in path), or a Personal Access Token with `repo` and `read:org` scopes

## Quick Start

### 1. Check & Package

```bash
npm run check       # Validate manifests, icons, pane invariants and the secret scan
npm test            # Unit + MCP stdio server tests
npm run pack        # Produce dist/github-0.1.0.zip
npm run smoke:zip   # Extract the zip to a temp dir and drive the packaged server over stdio
```

*(Optional)* `npm run verify:archive` loads the packed zip through Larry Agent's own bundle loader. It needs a Larry Agent checkout (esbuild + adm-zip from its `node_modules`):

```bash
LARRY_AGENT_REPO=/path/to/LarryAgent npm run verify:archive
```

### 2. Install in Larry Agent

1. Open **Tools & Plugins → Install Plugin**.
2. Choose **Development link** pointing to your local folder, **or** install the packaged `dist/github-0.1.0.zip`.
3. Open the **GitHub** tab in Larry Agent's Third Pane.

### 3. Sign In

- **Device Flow**: in the pane click *Sign in with GitHub*. The first time you are asked for an OAuth App **Client ID** — create one at [github.com/settings/applications/new](https://github.com/settings/applications/new) with **Enable Device Flow** checked, paste the Client ID, then enter the shown device code on `github.com/login/device`.
- **Personal Access Token**: paste a classic or fine-grained token with `repo` and `read:org` access and click *Connect*.

## Security & Privacy

- No accounts, tokens, client ids or secrets are bundled. Tokens live only in the plugin's `${PLUGIN_DATA}` JSON store (`auth.json`, atomic temp+rename writes) and are never logged — `src/logger.mjs` redacts registered secrets.
- Invalid credentials are never persisted: a Client ID is saved only after GitHub accepts the device-code request, and a PAT only after `GET /user` succeeds.
- The pane only loads what the host CSP allows; the single remote origin it uses is `https://avatars.githubusercontent.com`, declared through `resources/read` `_meta.ui.csp.resourceDomains`.
- `scripts/check-bundle.mjs` runs a secret-literal and hardcoded-account scan over the shipped bundle and fails the build on a match.

## Project Structure

```text
├── plugin.json            # Plugin metadata, i18n (en/zh) and logo
├── la-plugin.json         # Activation, events and dock icons
├── mcp_config.json        # Stdio MCP entrypoint (${PLUGIN_ROOT}/src/server.mjs)
├── src/                   # Zero-dependency Node ESM MCP server
├── ui/pane.html           # Third Pane MCP App HTML
├── assets/                # logo.svg + dock icons (color / glass dark+light)
├── demos/github-plugin/   # Standalone interactive UI prototype (zh/en, Light/Dark)
├── scripts/               # Bundle validator, zip packager and archive checks
├── tests/                 # Unit and MCP integration tests (node:test)
└── docs/                  # Change log, pitfalls, style digest and release notes
```

## Development

```bash
node --test tests/*.test.mjs   # run the tests directly
node scripts/check-bundle.mjs  # manifest / icon / pane / secret checks
node scripts/pack.mjs          # build dist/github-0.1.0.zip
```

You can preview the standalone interactive Third Pane UI by opening `demos/github-plugin/index.html` in a browser. Its repository and runner data is completely fictional; the demo listens for the host's `jellybot-demo-params` message (`theme`, `width`, `lang`).

## License

MIT — see [LICENSE](LICENSE).
