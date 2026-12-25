# STYLE — Style Digest

## Platform / tech choices
- Larry Agent plugin: Node ESM `.mjs`, zero external deps, stdio JSON-RPC 2.0 MCP server.
- UI: single-file `ui/pane.html` Third Pane MCP App; host communication through loopback host RPC (`ui/open-link`, `env.get`, `log.write`, etc.) and `appCall` for app-only panel tools.
- Tool split: model-visible `github_*` tools vs app-only `panel_*` tools marked `{ ui: { visibility: ["app"] } }`.
- Auth: GitHub OAuth Device Flow (user-supplied OAuth App Client ID, never bundled; host env `GITHUB_OAUTH_CLIENT_ID` honored) plus Personal Access Token sign-in. A client_id is persisted only after GitHub accepts the device-code request; invalid credentials are never stored.
- Credentials stored in `${PLUGIN_DATA}` with crash-safe atomic JSON store; never persisted elsewhere.
- Tests: `node --test tests/*.test.mjs` (node:test, zero deps); pane verified by a headless-Chrome CDP harness (unsandboxed iframe for eval, `mobile: false` for narrow-width checks).

## Visual style
- GitHub Primer: use functional tokens (`bgColor-default/muted/inset`, `fgColor-default/muted`, `borderColor-*`, accent/success/danger/attention) sourced from `@primer/primitives` light & dark themes.
- Icons strictly from `@primer/octicons` (mark-github, repo, git-branch, cpu/server for runners, graph for stats, check-circle/x-circle for status).
- GitHub-like layout: bordered cards with 10% stroke, neutral canvas, blue accent buttons, muted metadata rows, status dot chips.
- Login box mirrors github.com/login: both action buttons at 40px height, 14px/500 label, 6px radius, `0 16px` horizontal padding; no extra explanatory rows (e.g. scopes hint) inside the login box — keep only the buttons plus the short footer note.
- Dual light/dark themes (`data-theme` on `<html>`), zh/en i18n via dictionaries only.

## Plugin logo (assets/logo.svg)
- Just the GitHub round mark: `#24292f` disc at `r=128` touching all four edges of the 256 viewBox, transparent outside the disc, no baked tile rectangle, no `rx` (keeps `check-bundle`'s rule), no `prefers-color-scheme` rules.
- No `clip-path`: an inset `#ffffff` base circle (`r=118.5`) shows through the unclipped Octocat cutout (`translate(-11.130435 -8.347826) scale(11.130435)`), while a full-bleed `#24292f` circle behind it guarantees a clean outer rim — the white circle stays strictly inside the dark silhouette so no pale halo leaks on dark tiles.
- Tile hosts: site card `.lp-icon` is a 44px box with 6px padding plus 1px border (30px image box, `object-fit: contain`); host `.plugin-icon-frame` behaves the same — the SVG must therefore fill its viewBox edge-to-edge, no baked margin.
- The mark reads on both light and dark tiles because the dark disc is its own background; do not try to invert it with a media query (SVG in `<img>` follows the OS preference while the site theme is a manual toggle).
- Dock icons are separate: rounded-tile design (`rx 3.9` tile + clipped mark).
