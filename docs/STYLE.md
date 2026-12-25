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
- Dual light/dark themes (`data-theme` on `<html>` + `color-scheme: light dark`), header control toggles and persists the choice (demo) or follows host context (real pane).

## Interaction
- Render-all-from-state pattern in the pane (gmail style); escape external links via `ui/open-link`.
- Demo prototype is controllable via the host's demo-params message (`jellybot-demo-params`, fields `theme`, `width`, `lang`) and a header-level 中/EN pill toggle; `state.theme` and `state.lang` persist in `localStorage` so reloads keep both.
- Real pane syncs theme/lang from host context (`ui/initialize`, `host-context-changed`).
- Runners are org or repo scoped only (GitHub has no personal runners API); repo stats truncate to the 30 most recently pushed repos (`truncated: true`).

## i18n
- `STR.zh` / `STR.en` dictionaries + `t(key, params)`, `tn(n, oneKey, manyKey)`, `L({zh, en})` helpers; localized month names, relative timestamps and chart labels; every visible string (titles, toasts, aria labels, keyboard-handler messages) goes through the helpers — no hardcoded copy.
- Key parity between zh/en is asserted by a test; English-only plural `.one` forms are allowed (zh is invariant).
