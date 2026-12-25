// GitHub REST client used by the Third Pane and MCP tools.
// Uses Node built-in fetch only. Never logs tokens.

const API_BASE = "https://api.github.com";
const API_VERSION = "2022-11-28";

export class GitHubError extends Error {
  constructor(message, { status = 0, code = "", retryAfter = 0 } = {}) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseLinkNext(linkHeader) {
  if (!linkHeader) return "";
  for (const part of String(linkHeader).split(",")) {
    const m = /<([^>]+)>;\s*rel="next"/.exec(part);
    if (m) return m[1];
  }
  return "";
}

function describeHttpError(status, body) {
  const apiMsg = body?.message ? String(body.message) : "";
  if (status === 401) return "GitHub token is invalid or has expired. Sign in again.";
  if (status === 403) {
    if (/rate limit/i.test(apiMsg)) return "GitHub API rate limit reached. Try again later.";
    if (/SAML|SSO/i.test(apiMsg)) return "Organization requires SAML SSO authorization for this token.";
    return apiMsg || "GitHub refused the request (forbidden). Check token scopes.";
  }
  if (status === 404) return apiMsg || "Not found (or no access with this token).";
  if (status === 422) return apiMsg || "GitHub rejected the request parameters.";
  if (status >= 500) return "GitHub is temporarily unavailable. Try again shortly.";
  return apiMsg || `GitHub API error (HTTP ${status})`;
}

export class GitHubClient {
  constructor({ getToken, fetchImpl = globalThis.fetch, logger = null, apiBase = API_BASE } = {}) {
    this.getToken = getToken;
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.apiBase = apiBase;
    this._cache = new Map();
    this._inflight = new Map();
    this.lastRate = null;
  }

  clearCache() {
    this._cache.clear();
    this._inflight.clear();
  }

  clearCachePrefix(prefix) {
    for (const key of [...this._cache.keys()]) {
      if (key.startsWith(prefix)) this._cache.delete(key);
    }
    for (const key of [...this._inflight.keys()]) {
      if (key.startsWith(prefix)) this._inflight.delete(key);
    }
  }

  hasToken() {
    return Boolean(this.getToken && this.getToken());
  }

  async _request(url, { method = "GET", headers = {}, body, allow202 = false, timeoutMs = 20000 } = {}) {
    const token = this.getToken ? this.getToken() : "";
    if (!token) throw new GitHubError("Not signed in to GitHub.", { status: 401, code: "NO_TOKEN" });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": API_VERSION,
          Authorization: `Bearer ${token}`,
          "User-Agent": "larry-agent-github-plugin",
          ...headers,
        },
        body,
        signal: ctrl.signal,
      });

      const remaining = res.headers.get("x-ratelimit-remaining");
      const rateInfo = {
        limit: Number(res.headers.get("x-ratelimit-limit") || 0),
        remaining: remaining == null ? null : Number(remaining),
        reset: Number(res.headers.get("x-ratelimit-reset") || 0),
      };
      this.lastRate = rateInfo;

      if (res.status === 202 && allow202) {
        return { status: 202, data: null, headers: res.headers, rate: rateInfo };
      }

      let data = null;
      const text = await res.text();
      if (text) {
        try { data = JSON.parse(text); } catch { data = null; }
      }

      if (!res.ok) {
        const retryAfter = Number(res.headers.get("retry-after") || 0);
        throw new GitHubError(describeHttpError(res.status, data), { status: res.status, retryAfter });
      }
      return { status: res.status, data, headers: res.headers, rate: rateInfo };
    } catch (err) {
      if (err instanceof GitHubError) throw err;
      if (err?.name === "AbortError") {
        throw new GitHubError("GitHub request timed out.", { status: 0, code: "TIMEOUT" });
      }
      throw new GitHubError(`Network error contacting GitHub: ${err?.message || err}`, { status: 0, code: "NETWORK" });
    } finally {
      clearTimeout(timer);
    }
  }

  async get(url, { allow202 = false, timeoutMs = 20000 } = {}) {
    const full = url.startsWith("http") ? url : `${this.apiBase}${url}`;
    const { data } = await this._request(full, { allow202, timeoutMs });
    return data;
  }

  // Follow `Link: rel="next"` up to `maxPages` (default 3) and concat list items.
  // Some endpoints (e.g. Actions runners) return an object envelope such as
  // `{ total_count, runners: [...] }` instead of a bare array; pass `itemsKey`
  // for those. When such a response omits a Link header but `total_count`
  // exceeds what has been collected, request the next page by page number.
  async getAllPages(pathname, { maxPages = 3, perPage = 100, itemsKey = null } = {}) {
    const results = [];
    const sep = pathname.includes("?") ? "&" : "?";
    const base = `${this.apiBase}${pathname}${sep}per_page=${perPage}`;
    let url = base;
    for (let page = 0; page < maxPages && url; page++) {
      const { data, headers } = await this._request(url);
      const items = Array.isArray(data)
        ? data
        : itemsKey && Array.isArray(data?.[itemsKey])
          ? data[itemsKey]
          : [];
      results.push(...items);
      const next = parseLinkNext(headers.get("link"));
      if (next) {
        url = next;
        continue;
      }
      const total = Number(data?.total_count);
      url =
        !Array.isArray(data) && Number.isFinite(total) && items.length > 0 && results.length < total
          ? `${base}&page=${page + 2}`
          : "";
    }
    return results;
  }

  // Endpoints like /stats/* answer 202 while GitHub computes in the background.
  async getWithRetry(pathname, { attempts = 3, delayMs = 1200 } = {}) {
    let res = await this._request(`${this.apiBase}${pathname}`, { allow202: true });
    let tries = 1;
    while (res.status === 202 && tries < attempts) {
      await sleep(delayMs * tries);
      res = await this._request(`${this.apiBase}${pathname}`, { allow202: true });
      tries++;
    }
    return res.status === 202 ? null : res.data;
  }

  async _cached(key, ttlMs, loader) {
    const hit = this._cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    if (this._inflight.has(key)) return this._inflight.get(key);
    const p = (async () => {
      try {
        const value = await loader();
        this._cache.set(key, { at: Date.now(), value });
        return value;
      } finally {
        this._inflight.delete(key);
      }
    })();
    this._inflight.set(key, p);
    return p;
  }

  /* ---------- Profile & token metadata ---------- */

  async getAuthedUser() {
    return this._cached("user", 60_000, async () => {
      const { data, headers } = await this._request(`${this.apiBase}/user`);
      const scopesRaw = headers.get("x-oauth-scopes");
      const scopes = scopesRaw == null ? null : scopesRaw.split(",").map((s) => s.trim()).filter(Boolean);
      const tokenType = scopes == null ? "fine-grained" : "classic";
      return { user: data, scopes, tokenType };
    });
  }

  async listUserOrgs() {
    return this._cached("orgs", 120_000, async () => {
      const orgs = await this.getAllPages("/user/orgs", { maxPages: 2 });
      return orgs.map((o) => ({ login: o.login, avatarUrl: o.avatar_url || "", desc: o.description || "" }));
    });
  }

  // Returns org memberships with roles when the token can read them, else null.
  async listOrgMemberships() {
    return this._cached("org-memberships", 120_000, async () => {
      try {
        const raw = await this.getAllPages("/user/memberships/orgs?state=active", { maxPages: 2 });
        return raw
          .filter((m) => m && m.organization && m.organization.login)
          .map((m) => ({ login: m.organization.login, role: m.role || "member", state: m.state || "active" }));
      } catch {
        return null;
      }
    });
  }

  /* ---------- Repositories ---------- */

  async listRepos({ force = false } = {}) {
    if (force) this._cache.delete("repos");
    return this._cached("repos", 60_000, async () => {
      const raw = await this.getAllPages("/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed", { maxPages: 3, perPage: 100 });
      return raw.map(normalizeRepo);
    });
  }

  async listRepoRunners(owner, repo, { force = false } = {}) {
    const key = `runners:repo:${owner}/${repo}`;
    if (force) this._cache.delete(key);
    return this._cached(key, 30_000, async () => {
      const raw = await this.getAllPages(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runners`, { maxPages: 4, itemsKey: "runners" });
      return raw.map((r) => normalizeRunner(r, { scope: "repo", scopeKey: `${owner}/${repo}`, repoId: `${owner}/${repo}` }));
    });
  }

  async listOrgRunners(org, { force = false } = {}) {
    const key = `runners:org:${org}`;
    if (force) this._cache.delete(key);
    return this._cached(key, 30_000, async () => {
      const raw = await this.getAllPages(`/orgs/${encodeURIComponent(org)}/actions/runners`, { maxPages: 4, itemsKey: "runners" });
      return raw.map((r) => normalizeRunner(r, { scope: "org", scopeKey: org, repoId: "" }));
    });
  }

  async listOrgRunnerGroups(org) {
    return this._cached(`runner-groups:${org}`, 120_000, async () => {
      try {
        const data = await this.get(`/orgs/${encodeURIComponent(org)}/actions/runner-groups?per_page=100`);
        return Array.isArray(data?.runner_groups) ? data.runner_groups.map((g) => ({ id: g.id, name: g.name, visibility: g.visibility, isDefault: Boolean(g.default) })) : [];
      } catch {
        return [];
      }
    });
  }

  /* ---------- Workflow runs / recent jobs ---------- */

  async listRepoRuns(owner, repo, perPage = 8) {
    return this._cached(`runs:${owner}/${repo}:${perPage}`, 45_000, async () => {
      try {
        const data = await this.get(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=${perPage}`);
        const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
        return runs.map((r) => ({
          id: r.id,
          title: r.display_title || r.name || `Run #${r.run_number}`,
          workflow: r.name || "",
          repo: `${owner}/${repo}`,
          branch: r.head_branch || "",
          status: r.status || "",
          conclusion: r.conclusion || "",
          event: r.event || "",
          runNumber: r.run_number || 0,
          htmlUrl: r.html_url || "",
          createdAt: r.created_at || "",
          updatedAt: r.updated_at || "",
          actor: r.actor?.login || "",
        }));
      } catch {
        return [];
      }
    });
  }

  /* ---------- Code stats ---------- */

  async getRepoLanguages(owner, repo) {
    return this._cached(`langs:${owner}/${repo}`, 300_000, async () => {
      try {
        const data = await this.get(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/languages`);
        if (!data || typeof data !== "object") return {};
        const out = {};
        for (const [name, bytes] of Object.entries(data)) {
          const n = Number(bytes || 0);
          if (n > 0) out[name] = n;
        }
        return out;
      } catch {
        return {};
      }
    });
  }

  async getRepoCommitActivity(owner, repo) {
    return this._cached(`activity:${owner}/${repo}`, 300_000, async () => {
      try {
        const data = await this.getWithRetry(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/stats/commit_activity`);
        if (!Array.isArray(data)) return null;
        return data.map((w) => ({
          weekStart: Number(w.week || 0) * 1000,
          total: Number(w.total || 0),
          days: Array.isArray(w.days) ? w.days.map(Number) : [0, 0, 0, 0, 0, 0, 0],
        }));
      } catch {
        return null;
      }
    });
  }

  async getRepoContributors(owner, repo) {
    return this._cached(`contributors:${owner}/${repo}`, 300_000, async () => {
      try {
        const data = await this.getWithRetry(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/stats/contributors`);
        if (!Array.isArray(data)) return null;
        return data
          .filter((c) => c && c.author)
          .map((c) => {
            const weeks = Array.isArray(c.weeks) ? c.weeks : [];
            return {
              login: c.author.login || "",
              avatarUrl: c.author.avatar_url || "",
              total: Number(c.total || 0),
              weeks: weeks.map((w) => ({
                w: Number(w.w || 0) * 1000,
                a: Number(w.a || 0),
                d: Number(w.d || 0),
                c: Number(w.c || 0),
              })),
            };
          });
      } catch {
        return null;
      }
    });
  }
}

export function normalizeRepo(r) {
  const [owner, name] = String(r.full_name || "").split("/");
  return {
    id: String(r.id),
    owner: owner || r.owner?.login || "",
    name: name || r.name || "",
    fullName: r.full_name || "",
    private: Boolean(r.private),
    fork: Boolean(r.fork),
    forkOf: r.fork ? (r.parent?.full_name || "") : "",
    desc: r.description || "",
    lang: r.language || "",
    stars: Number(r.stargazers_count || 0),
    forks: Number(r.forks_count || 0),
    openIssues: Number(r.open_issues_count || 0),
    branch: r.default_branch || "main",
    htmlUrl: r.html_url || "",
    pushedAt: r.pushed_at || "",
    pushedAtMs: r.pushed_at ? Date.parse(r.pushed_at) : 0,
    updatedAt: r.updated_at || "",
    createdAt: r.created_at || "",
    admin: Boolean(r.permissions?.admin),
    sizeKb: Number(r.size || 0),
  };
}

export function normalizeRunner(r, { scope, scopeKey, repoId = "" }) {
  return {
    id: String(r.id),
    name: r.name || `runner-${r.id}`,
    os: r.os || "unknown",
    status: r.status || "offline",
    busy: Boolean(r.busy),
    version: r.version || "",
    groupId: r.runner_group_id ?? null,
    labels: Array.isArray(r.labels) ? r.labels.map((l) => (typeof l === "string" ? l : l?.name)).filter(Boolean) : [],
    ephemeral: Boolean(r.ephemeral),
    scope,
    scopeKey,
    repoId,
  };
}
