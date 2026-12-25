# HANDOFF — Project Status

- `github` plugin is feature complete: manifests, zero-dependency MCP server, Third Pane UI, GitHub OAuth Device Flow + Personal Access Token sign-in, repo browsing, Actions runners, code stats and workflow listing.
- Auth state lives only in `${PLUGIN_DATA}` (`auth.json`); a fresh install starts signed out and never touches the network until the user signs in.
- OAuth Device Flow requires a user-supplied OAuth App Client ID (entered in the pane, or supplied via the host environment `GITHUB_OAUTH_CLIENT_ID`); no client id or secret is bundled.
- Closed (v0.1.3): the `/plugins/` card icon now fills its image box edge-to-edge — `assets/logo.svg` is a `#24292f` disc at `r=128` (transparent outside), inset white base `r=118.5`, unclipped Octocat mark scaled to 256; no baked tile, `rx`, `clip-path` or `prefers-color-scheme`. Verified on light + dark tiles in headless Chrome; no pale halo or white margin.
- Dock icons stay the rounded-tile design (`rx 3.9` tile + clipped mark); the frame-less silhouette variant was rejected and rolled back — do not reintroduce it without an explicit new request.
- v0.1.3 is live on larryagent.net (`plugin-github-v0.1.3`, 60,563 bytes, sha256 `84af8708…021e43`, icon sha256 `c2ad811f…43166`); further releases need a `plugin.json` version bump + push + `POST /api/admin/plugins/github/build {publish:true}`. See docs/DEPLOY.md.
- Checks before shipping: `npm run check`, `npm test`, `npm run pack`, `npm run smoke:zip` (and `npm run verify:archive` when a Larry Agent checkout is available).
