# PITFALLS — Lessons Learned

> One entry per pitfall (symptom → root cause → fix).

- Host installs its own copy of a plugin (runtime files only, no `scripts/`), so edits in the workspace do not reach a running host until the plugin is repacked (`node scripts/pack.mjs` → `dist/<name>-<version>.zip`) and reinstalled or re-linked.
- Larry Agent's own window is not scriptable through accessibility APIs → drive it through screen captures / OCR when verifying the host UI.
- Headless-Chrome CDP harness: `sandbox="allow-scripts"` iframes make `contentWindow.eval` throw `SecurityError` → keep the harness iframe unsandboxed (the real host still sandboxes the MCP App). `Emulation.setDeviceMetricsOverride` with `mobile: true` lays out at 980px so narrow-width overflow checks silently pass → use `mobile: false`.
- GitHub REST: there is no `/user/actions/runners` or `/orgs/{org}/actions/runs`; runners are org/repo-scoped (`/orgs/{org}/actions/runners`, `/repos/{owner}/{repo}/actions/runners`). Stats endpoints may return `202` and need retry; unauthenticated limits are 60 req/h.
- GitHub Device Flow needs a registered OAuth App client_id; arbitrary ids are rejected. Persist a user-entered client_id only after GitHub accepts the device-code request, otherwise a stale invalid id is stored.
- The pane login buttons mirror github.com/login metrics (`40px` tall, `14px/500`, `6px` radius, `0 16px` padding); verify with a computed-style probe instead of eyeballing.
- Patching a large single-file HTML pane can silently duplicate a function → grep `function <name>` before re-adding a helper and re-parse the pane script after each patch batch.
- After an i18n conversion, hardcoded strings survive in low-traffic paths (toasts, key handlers) → scan the pane script for CJK outside the dictionaries and assert 0 residual matches per language headlessly.
- Dictionaries with English plural-only keys (`*.one`) break a naive zh/en key-parity test → allow `en`-only `.one` forms.
- MCP App pane runs under the host's strict CSP (`default-src 'none'`; `img-src 'self' data: blob:` plus `resources/read` `_meta.ui.csp.resourceDomains`); an `<img src>` to an undeclared host is blocked → declare `https://avatars.githubusercontent.com` there (pure `scheme://host[:port]`) and build avatar URLs at runtime; `check-bundle.mjs` rejects literal `<img src="http…">` in `ui/pane.html`.
- Writing `${PLUGIN_DATA}/auth.json` while Larry Agent runs does not update an already-started plugin server (the store loads once at server start) → restart the plugin so the in-memory session picks up the stored auth.
- On Windows, building `file:///` URLs with `path.join` + `.split(path.sep).join("/")` avoids a shell-mangled `/\//g` regex turning `E:\…` into an unsupported `e:` URL.
