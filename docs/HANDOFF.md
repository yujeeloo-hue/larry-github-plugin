# HANDOFF — Project Status

- `github` plugin is feature complete: manifests, zero-dependency MCP server, Third Pane UI, GitHub OAuth Device Flow + Personal Access Token sign-in, repo browsing, Actions runners, code stats and workflow listing.
- Auth state lives only in `${PLUGIN_DATA}` (`auth.json`); a fresh install starts signed out and never touches the network until the user signs in.
- OAuth Device Flow requires a user-supplied OAuth App Client ID (entered in the pane, or supplied via the host environment `GITHUB_OAUTH_CLIENT_ID`); no client id or secret is bundled.
- Closed (v0.1.4): the plugin logo leaves a 2–3px gap to the host square frame. `assets/logo.svg` wraps the full-bleed drawing in `<g transform="translate(8.347826 8.347826) scale(0.9347826)">` (43/46); measured in the host CSS replica at DPR 4: detail 48px frame gap 2.5–2.75px, install 40px 2.25–2.5px, row 36px 2.0–2.5px, all 2.0–2.8px on light and dark, no pale halo (gap RGB = page bg `[16,18,23]`, max luminance 17.9), white base still strictly inside the dark rim. Site tile `.lp-icon` now shows a 28px disc inside its 30px image box (~8px breathing room).
- Dock icons stay the rounded-tile design (`rx 3.9` tile + clipped mark); the frame-less silhouette variant was rejected and rolled back — do not reintroduce it without an explicit new request.
- v0.1.4 is live on larryagent.net (`plugin-github-v0.1.4`, release hashes in docs/DEPLOY.md); further releases need a `plugin.json` version bump + push + `POST /api/admin/plugins/github/build {publish:true}`. See docs/DEPLOY.md.
- Local Larry Agent install (`~/Library/Application Support/jellybot/plugins/github`) was updated in place to v0.1.4 (same logo sha256 as repo); the running app caches the plugin bundle logo at load, so restart the plugin/app to see the new icon in the Plugins panel.
- Checks before shipping: `npm run check`, `npm test`, `npm run pack`, `npm run smoke:zip` (and `npm run verify:archive` when a Larry Agent checkout is available).
