// MCP tool definitions + handlers for the GitHub plugin.
// Model-visible tools read live GitHub data; panel_* tools are app-only (Third Pane).

import { GitHubError } from "./githubClient.mjs";

const APP_ONLY_META = { ui: { visibility: ["app"] } };

function jsonResult(payload, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

function requireAuth(auth) {
  if (!auth.store.isSignedIn()) {
    throw new Error("Not signed in to GitHub. Open the GitHub pane to sign in first.");
  }
}

function toError(err) {
  if (err instanceof GitHubError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

export const MODEL_TOOLS = [
  {
    name: "github_get_profile",
    description: "Get the signed-in GitHub account profile and token type/scopes (never returns the token).",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "github_list_repos",
    description: "List repositories visible to the signed-in GitHub account, optionally filtered by a query and sorted.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive filter over owner/name, description and language." },
        visibility: { type: "string", enum: ["all", "public", "private"], description: "Visibility filter (default all)." },
        sort: { type: "string", enum: ["pushed", "name", "stars"], description: "Sort order (default pushed)." },
        limit: { type: "number", description: "Max repositories to return (1-100, default 30)." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "github_list_runners",
    description: "List self-hosted Actions runners for the signed-in user's organizations and repositories, with online/busy status.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["all", "org", "repo"], description: "Runner scope filter (default all)." },
        repo: { type: "string", description: "Optional owner/name to narrow repository runners." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "github_get_code_stats",
    description: "Aggregate commit activity, additions/deletions, contributor counts and language breakdown over a recent period.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "Optional owner/name; omit to aggregate across all repositories." },
        periodDays: { type: "number", enum: [30, 90, 180, 365], description: "Lookback window in days (default 180)." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "github_list_workflows",
    description: "List recent Actions workflow runs for a repository (owner/name), newest first.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "Repository in owner/name form." },
        limit: { type: "number", description: "Max runs to return (1-20, default 10)." },
      },
      required: ["repo"],
    },
    annotations: { readOnlyHint: true },
  },
];

export const PANEL_TOOLS = [
  {
    name: "panel_get_state",
    description: "Return the current Third Pane state (auth status, repositories, orgs).",
    inputSchema: { type: "object", properties: { forceRefresh: { type: "boolean" } } },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_get_runners",
    description: "Return self-hosted runners grouped by organization and repository plus totals.",
    inputSchema: { type: "object", properties: { forceRefresh: { type: "boolean" } } },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_get_repo_detail",
    description: "Return one repository with language breakdown, attached runners and 180-day stats.",
    inputSchema: {
      type: "object",
      properties: { repoId: { type: "string" }, periodDays: { type: "number" } },
      required: ["repoId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_get_insights",
    description: "Return aggregated code stats for the selected repositories and period.",
    inputSchema: {
      type: "object",
      properties: {
        repoIds: { type: "array", items: { type: "string" } },
        periodDays: { type: "number" },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_start_device_flow",
    description: "Start GitHub OAuth Device Flow using the user-supplied OAuth App client id.",
    inputSchema: { type: "object", properties: { clientId: { type: "string" } } },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_cancel_device_flow",
    description: "Cancel the pending GitHub OAuth Device Flow.",
    inputSchema: { type: "object", properties: {} },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_check_device",
    description: "Poll GitHub once for the pending Device Flow authorization status.",
    inputSchema: { type: "object", properties: {} },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_sign_in_token",
    description: "Sign in with a Personal Access Token (validated against /user before saving).",
    inputSchema: { type: "object", properties: { token: { type: "string" } }, required: ["token"] },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_sign_out",
    description: "Sign out and delete the stored GitHub token.",
    inputSchema: { type: "object", properties: {} },
    _meta: APP_ONLY_META,
  },
  {
    name: "panel_set_client_id",
    description: "Save a user-supplied GitHub OAuth App client id (no secret needed for Device Flow).",
    inputSchema: { type: "object", properties: { clientId: { type: "string" } }, required: ["clientId"] },
    _meta: APP_ONLY_META,
  },
];

export const ALL_TOOLS = [...MODEL_TOOLS, ...PANEL_TOOLS];

export function createToolHandlers({ auth, client, panel, logger }) {
  return {
    /* ---------- Model-visible ---------- */

    async github_get_profile() {
      try {
        requireAuth(auth);
        const account = await auth.refreshProfile();
        return jsonResult({ account, rate: client.lastRate || null });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async github_list_repos(args = {}) {
      try {
        requireAuth(auth);
        let repos = await client.listRepos();
        const vis = args.visibility || "all";
        repos = repos.slice();
        if (vis === "private") repos = repos.filter((r) => r.private);
        if (vis === "public") repos = repos.filter((r) => !r.private);
        const q = String(args.query || "").trim().toLowerCase();
        if (q) {
          repos = repos.filter((r) =>
            r.fullName.toLowerCase().includes(q) ||
            r.desc.toLowerCase().includes(q) ||
            r.lang.toLowerCase().includes(q));
        }
        const sort = args.sort || "pushed";
        if (sort === "name") repos.sort((a, b) => a.fullName.localeCompare(b.fullName));
        else if (sort === "stars") repos.sort((a, b) => b.stars - a.stars);
        else repos.sort((a, b) => b.pushedAtMs - a.pushedAtMs);
        const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
        return jsonResult({ total: repos.length, repos: repos.slice(0, limit) });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async github_list_runners(args = {}) {
      try {
        requireAuth(auth);
        const data = await panel.getRunners();
        const scope = args.scope || "all";
        const out = [];
        if (scope !== "repo") {
          for (const o of data.orgs || []) {
            for (const r of o.runners) {
              const group = (o.groups.find((g) => g.id === r.groupId) || {}).name || "";
              out.push({ ...r, org: o.org, group });
            }
          }
        }
        if (scope !== "org") {
          for (const [repoName, runners] of Object.entries(data.repoRunners || {})) {
            if (args.repo && repoName.toLowerCase() !== String(args.repo).toLowerCase()) continue;
            for (const r of runners) out.push({ ...r, repo: repoName, group: "" });
          }
        }
        return jsonResult({ total: out.length, runners: out });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async github_get_code_stats(args = {}) {
      try {
        requireAuth(auth);
        let repoIds = [];
        if (args.repo) {
          const repos = await client.listRepos();
          const hit = repos.find((r) => r.fullName.toLowerCase() === String(args.repo).toLowerCase());
          if (!hit) throw new Error(`Repository not found in your account: ${args.repo}`);
          repoIds = [hit.id];
        }
        const periodDays = [30, 90, 180, 365].includes(Number(args.periodDays)) ? Number(args.periodDays) : 180;
        const stats = await panel.getInsights({ repoIds, periodDays });
        return jsonResult({
          repoCount: stats.repoCount,
          periodDays: stats.periodDays,
          totals: stats.totals,
          contributorCount: stats.contributorCount,
          contributors: stats.contributors.slice(0, 15),
          languages: stats.languages,
        });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async github_list_workflows(args = {}) {
      try {
        requireAuth(auth);
        const [owner, name] = String(args.repo || "").split("/");
        if (!owner || !name) throw new Error("repo must be owner/name.");
        const limit = Math.min(20, Math.max(1, Number(args.limit) || 10));
        const runs = await client.listRepoRuns(owner, name, limit);
        return jsonResult({ repo: `${owner}/${name}`, total: runs.length, runs });
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    /* ---------- App-only Third Pane ---------- */

    async panel_get_state(args = {}) {
      try {
        const state = await panel.getState({ forceRefresh: Boolean(args.forceRefresh) });
        return jsonResult({ ...state, pendingDevice: auth.getStatus().pendingDevice });
      } catch (err) {
        logger?.warn?.("panel.get_state_failed", { error: toError(err) });
        return jsonResult({ mode: "error", auth: auth.getStatus(), error: toError(err), repos: [], orgs: [] });
      }
    },

    async panel_get_runners(args = {}) {
      try {
        if (!auth.store.isSignedIn()) return jsonResult({ error: "Not signed in." }, true);
        const data = await panel.getRunners({ forceRefresh: Boolean(args.forceRefresh) });
        return jsonResult(data);
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_get_repo_detail(args = {}) {
      try {
        if (!auth.store.isSignedIn()) return jsonResult({ error: "Not signed in." }, true);
        const detail = await panel.getRepoDetail({ repoId: args.repoId, periodDays: Number(args.periodDays) || 180 });
        return jsonResult(detail);
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_get_insights(args = {}) {
      try {
        if (!auth.store.isSignedIn()) return jsonResult({ error: "Not signed in." }, true);
        const repoIds = Array.isArray(args.repoIds) ? args.repoIds : [];
        const periodDays = Number(args.periodDays) || 180;
        const stats = await panel.getInsights({ repoIds, periodDays });
        return jsonResult(stats);
      } catch (err) {
        return jsonResult({ error: toError(err) }, true);
      }
    },

    async panel_start_device_flow(args = {}) {
      try {
        const pending = await auth.startDeviceFlow(args.clientId);
        return jsonResult({ ok: true, pendingDevice: pending, auth: auth.getStatus() });
      } catch (err) {
        const code = err instanceof Error ? err.message : String(err);
        return jsonResult({ ok: false, error: code }, true);
      }
    },

    async panel_cancel_device_flow() {
      auth.cancelDeviceFlow();
      return jsonResult({ ok: true });
    },

    async panel_check_device() {
      const status = await auth.pollDeviceNow();
      return jsonResult({ ok: true, ...status });
    },

    async panel_sign_in_token(args = {}) {
      try {
        const account = await auth.signInWithToken(args.token);
        client.clearCache();
        return jsonResult({ ok: true, account });
      } catch (err) {
        return jsonResult({ ok: false, error: toError(err) }, true);
      }
    },

    async panel_sign_out() {
      await auth.signOut();
      return jsonResult({ ok: true });
    },

    async panel_set_client_id(args = {}) {
      const id = String(args.clientId || "").trim();
      if (!id) return jsonResult({ ok: false, error: "clientId is required." }, true);
      await auth.store.setClientId(id);
      return jsonResult({ ok: true, hasClientId: true });
    },
  };
}
