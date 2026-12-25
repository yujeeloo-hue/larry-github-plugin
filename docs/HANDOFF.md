# HANDOFF — Project Status

- `github` plugin is feature complete for v0.1.0: manifests, zero-dependency MCP server, Third Pane UI, GitHub OAuth Device Flow + Personal Access Token sign-in, repo browsing, Actions runners, code stats and workflow listing.
- Auth state lives only in `${PLUGIN_DATA}` (`auth.json`); a fresh install starts signed out and never touches the network until the user signs in.
- OAuth Device Flow requires a user-supplied OAuth App Client ID (entered in the pane, or supplied via the host environment `GITHUB_OAUTH_CLIENT_ID`); no client id or secret is bundled.
- Dock icons use the rounded-tile design (`rx 3.9` tile + clipped mark). The frame-less silhouette variant was rejected and rolled back; do not reintroduce it without an explicit new request.
- v0.1.0 is published on larryagent.net (`/plugins/` card live, cloud build from `main` @ `c2516ee`); further releases just need a `plugin.json` version bump + push + `POST /api/admin/plugins/github/build {publish:true}`. See docs/DEPLOY.md.
- Checks before shipping: `npm run check`, `npm test`, `npm run pack`, `npm run smoke:zip` (and `npm run verify:archive` when a Larry Agent checkout is available).
