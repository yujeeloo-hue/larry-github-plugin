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
- Just the GitHub round mark: full-bleed drawing (`#24292f` disc `r=128`, transparent outside, inset `#ffffff` base `r=118.5`, unclipped Octocat cutout at `translate(-11.130435 -8.347826) scale(11.130435)`) wrapped in one `<g transform="translate(8.347826 8.347826) scale(0.9347826)">` = 43/46 scale. The visible disc is `r≈119.65` centred at 128, leaving ~8.35 viewBox units (3.26%) of transparent margin on every side; no baked tile, no `rx`, no `prefers-color-scheme`, and `clip-path` is still forbidden.
- No `clip-path`: the white base circle stays strictly inside the dark silhouette (ratio 118.5/128 preserved by the group scale, gap ≈1.6px at detail size), so no pale halo leaks on dark tiles.
- Host frames rule the inset: `.plugin-icon-frame.has-image` sets `padding: 0; background: transparent` and paints the SVG edge-to-edge into the content box (border-box minus its 1px border, `object-fit: cover`): plugin detail 48×48/r11 → 46px slot, install preview 40×40/r9 → 38px, list row 36×36/r8 → 34px. Scale 43/46 gives disc 43.0 / 35.5 / 31.8px and a 2.5 / 2.2 / 2.1px gap to the outer square frame — the required 2–3px in all three.
- Site card `.lp-icon` is 44px with 6px padding plus 1px border (30px image box, `object-fit: contain`): the same SVG renders a 28px disc with ~8px breathing room, still filling the tile visually.
- The mark reads on both light and dark tiles because the dark disc is its own background; do not invert it with a media query (SVG in `<img>` follows the OS preference while the site theme is a manual toggle).
- Dock icons are separate: rounded-tile design (`rx 3.9` tile + clipped mark).

## Insights
- Commit activity is bucketed by UTC day (REST `commit_activity` `days`), additions/deletions stay weekly because GitHub only reports weekly line counts (`按周统计` / `Weekly` in the diff card legend) — never invent a daily split of weekly line counts. Chart dates format in UTC, and dense daily series use a single hover overlay that derives the hovered day from pointer x instead of per-day hit rects.
