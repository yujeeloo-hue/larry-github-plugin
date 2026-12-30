import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AuthStore } from "../src/store.mjs";
import { GitHubAuthManager } from "../src/auth.mjs";
import { GitHubClient, GitHubError, normalizeRepo, normalizeRunner } from "../src/githubClient.mjs";
import { PanelService } from "../src/panelService.mjs";
import { ALL_TOOLS, createToolHandlers } from "../src/tools.mjs";

async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), "gh-plugin-test-"));
}

function jsonResponse(data, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("AuthStore persists session to 0600 file and never exposes token in toPublic()", async () => {
  const dir = await tempDir();
  const store = await new AuthStore(dir).init();
  assert.equal(store.isSignedIn(), false);
  await store.setSession({
    token: "ghp_secret_token_value_123456",
    method: "pat",
    login: "octocat",
    name: "The Octocat",
    avatarUrl: "https://example.invalid/a.png",
    htmlUrl: "https://github.com/octocat",
    scopes: ["repo", "read:org"],
    tokenType: "classic",
  });
  const pub = store.toPublic();
  assert.equal(pub.login, "octocat");
  assert.ok(!JSON.stringify(pub).includes("ghp_"), "public projection must not include token");
  assert.ok(!("token" in pub));
  const raw = JSON.parse(await fs.readFile(path.join(dir, "auth.json"), "utf8"));
  assert.equal(raw.token, "ghp_secret_token_value_123456");
  // reload from disk
  const store2 = await new AuthStore(dir).init();
  assert.equal(store2.getToken(), "ghp_secret_token_value_123456");
  assert.equal(store2.data.login, "octocat");
  await store2.clearSession();
  assert.equal(store2.isSignedIn(), false);
});

test("AuthStore recovers from a corrupt auth.json without throwing", async () => {
  const dir = await tempDir();
  await fs.writeFile(path.join(dir, "auth.json"), "{not json", "utf8");
  const store = await new AuthStore(dir).init();
  assert.equal(store.isSignedIn(), false);
});

test("signInWithToken validates against /user, stores scopes + token type", async () => {
  const dir = await tempDir();
  const store = await new AuthStore(dir).init();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    return jsonResponse(
      { login: "octocat", name: "The Octocat", avatar_url: "https://x/a.png", html_url: "https://github.com/octocat" },
      { headers: { "x-oauth-scopes": "repo, read:org, read:user" } },
    );
  };
  const auth = new GitHubAuthManager({ store, fetchImpl, logger: null });
  const account = await auth.signInWithToken("ghp_abcdef123456");
  assert.equal(account.login, "octocat");
  assert.equal(account.tokenType, "classic");
  assert.deepEqual(account.scopes, ["repo", "read:org", "read:user"]);
  assert.equal(store.getToken(), "ghp_abcdef123456");
  assert.equal(calls[0].url, "https://api.github.com/user");
  assert.equal(calls[0].auth, "Bearer ghp_abcdef123456");
});

test("signInWithToken surfaces 401 as a clear error and keeps store signed out", async () => {
  const dir = await tempDir();
  const store = await new AuthStore(dir).init();
  const fetchImpl = async () => jsonResponse({ message: "Bad credentials" }, { status: 401 });
  const auth = new GitHubAuthManager({ store, fetchImpl, logger: null });
  await assert.rejects(() => auth.signInWithToken("bad_token_value_123"), /invalid or has expired/i);
  assert.equal(store.isSignedIn(), false);
});

test("fine-grained token without x-oauth-scopes header is detected as fine-grained", async () => {
  const dir = await tempDir();
  const store = await new AuthStore(dir).init();
  const fetchImpl = async () => jsonResponse({ login: "fg-user", avatar_url: "", html_url: "" });
  const auth = new GitHubAuthManager({ store, fetchImpl, logger: null });
  const account = await auth.signInWithToken("github_pat_1234567890");
  assert.equal(account.tokenType, "fine-grained");
  assert.deepEqual(account.scopes, []);
});

test("startDeviceFlow requires a client id and never falls back to a bundled one", async () => {
  const dir = await tempDir();
  const store = await new AuthStore(dir).init();
  const auth = new GitHubAuthManager({ store, fetchImpl: async () => { throw new Error("should not be called"); }, logger: null, env: {} });
  await assert.rejects(() => auth.startDeviceFlow(), /GITHUB_CLIENT_ID_REQUIRED/);
  await assert.rejects(() => auth.startDeviceFlow("bad"), /GITHUB_CLIENT_ID_INVALID/);
});

test("Device Flow: starts, polls authorization_pending, then completes and saves session", async () => {
  const dir = await tempDir();
  const store = await new AuthStore(dir).init();
  let tokenPolls = 0;
  const fetchImpl = async (url, init) => {
    const body = String(init.body || "");
    if (url === "https://github.com/login/device/code") {
      assert.match(body, /client_id=Iv1\.testclient123/);
      assert.match(body, /scope=repo/);
      return jsonResponse({
        device_code: "devcode-123",
        user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device",
        expires_in: 900,
        interval: 5,
      });
    }
    if (url === "https://github.com/login/oauth/access_token") {
      tokenPolls++;
      if (tokenPolls < 2) return jsonResponse({ error: "authorization_pending" });
      return jsonResponse({ access_token: "gho_device_token_abcdef", scope: "repo,read:org" });
    }
    if (url === "https://api.github.com/user") {
      return jsonResponse({ login: "device-user", name: "Device User", avatar_url: "https://x/b.png", html_url: "https://github.com/device-user" });
    }
    throw new Error(`unexpected url ${url}`);
  };
  const auth = new GitHubAuthManager({ store, fetchImpl, logger: null, env: {} });
  const pending = await auth.startDeviceFlow("Iv1.testclient123");
  assert.equal(pending.userCode, "ABCD-1234");
  assert.equal(store.data.oauthClientId, "Iv1.testclient123");
  // Drive polls manually.
  await auth.pollDeviceNow(); // pending
  assert.equal(store.isSignedIn(), false);
  await auth.pollDeviceNow(); // token granted
  assert.equal(store.isSignedIn(), true);
  assert.equal(store.data.login, "device-user");
  assert.equal(store.data.method, "device");
  assert.deepEqual(store.data.scopes, ["repo", "read:org"]);
  auth.dispose();
});

test("Device Flow: invalid client id maps to GITHUB_CLIENT_ID_INVALID", async () => {
  const dir = await tempDir();
  const store = await new AuthStore(dir).init();
  const fetchImpl = async () => jsonResponse({ error: "unauthorized_client" }, { status: 404 });
  const auth = new GitHubAuthManager({ store, fetchImpl, logger: null, env: {} });
  await assert.rejects(() => auth.startDeviceFlow("Iv1.badclient"), /GITHUB_CLIENT_ID_INVALID/);
  assert.equal(store.data.oauthClientId, "");
});

test("GitHubClient retries 202 responses for stats endpoints", async () => {
  let calls = 0;
  const client = new GitHubClient({
    getToken: () => "t",
    fetchImpl: async () => {
      calls++;
      if (calls < 3) return new Response("", { status: 202 });
      return jsonResponse([{ week: 1700000000, total: 3, days: [0, 0, 1, 1, 1, 0, 0] }]);
    },
  });
  const data = await client.getWithRetry("/repos/a/b/stats/commit_activity", { attempts: 3, delayMs: 1 });
  assert.equal(calls, 3);
  assert.equal(data.length, 1);
});

test("GitHubClient paginates via Link header and caches results", async () => {
  let hits = 0;
  const fetchImpl = async (url) => {
    hits++;
    if (!url.includes("page=2")) {
      return jsonResponse([{ id: 1, full_name: "a/one", private: false, fork: false, pushed_at: "2026-01-01T00:00:00Z" }], {
        headers: { link: '<https://api.github.com/user/repos?page=2>; rel="next"' },
      });
    }
    return jsonResponse([{ id: 2, full_name: "a/two", private: true, fork: true, pushed_at: "2026-01-02T00:00:00Z" }]);
  };
  const client = new GitHubClient({ getToken: () => "t", fetchImpl });
  const repos = await client.listRepos();
  assert.equal(repos.length, 2);
  assert.equal(repos[1].private, true);
  assert.equal(repos[1].fork, true);
  const repos2 = await client.listRepos();
  assert.equal(repos2.length, 2);
  assert.equal(hits, 2, "second call must come from cache");
});

test("listRepoRunners reads the { total_count, runners } envelope (regression)", async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    return jsonResponse({
      total_count: 1,
      runners: [{ id: 2, name: "demo-mac-runner", os: "macOS", status: "online", busy: false, version: "2.339.1", labels: [{ name: "self-hosted" }, { name: "macOS" }] }],
    });
  };
  const client = new GitHubClient({ getToken: () => "t", fetchImpl });
  const runners = await client.listRepoRunners("acme", "demo-repo", { force: true });
  assert.equal(runners.length, 1);
  assert.equal(runners[0].name, "demo-mac-runner");
  assert.equal(runners[0].status, "online");
  assert.equal(runners[0].scope, "repo");
  assert.equal(runners[0].repoId, "acme/demo-repo");
  assert.ok(requests[0].includes("/repos/acme/demo-repo/actions/runners"));
});

test("listOrgRunners reads the { total_count, runners } envelope and pages by total_count", async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    if (url.includes("page=2")) {
      return jsonResponse({ total_count: 2, runners: [{ id: 9, name: "r2", os: "Linux", status: "online", busy: false, labels: [] }] });
    }
    return jsonResponse({ total_count: 2, runners: [{ id: 8, name: "r1", os: "Linux", status: "offline", busy: false, labels: [] }] });
  };
  const client = new GitHubClient({ getToken: () => "t", fetchImpl });
  const runners = await client.listOrgRunners("acme", { force: true });
  assert.deepEqual(runners.map((r) => r.name), ["r1", "r2"]);
  assert.equal(runners[0].scope, "org");
  assert.ok(requests.length >= 2, "must request the second page when total_count exceeds the first page");
});

test("PanelService.getRunners surfaces repo runners from the envelope response", async () => {
  const dir = await tempDir();
  const store = await new AuthStore(dir).init();
  await store.setSession({ token: "t", method: "pat", login: "octocat", name: "O", avatarUrl: "", htmlUrl: "", scopes: ["repo"], tokenType: "classic" });
  const fetchImpl = async (url) => {
    if (url.includes("/user/repos")) {
      return jsonResponse([{ id: 1, full_name: "octocat/demo", private: false, fork: false, pushed_at: "2026-01-01T00:00:00Z", permissions: { admin: true } }]);
    }
    if (url.includes("/user/orgs") || url.includes("/user/memberships")) return jsonResponse([]);
    if (url.includes("/user")) return jsonResponse({ login: "octocat", name: "O", avatar_url: "", html_url: "" });
    if (url.includes("/repos/octocat/demo/actions/runners")) {
      return jsonResponse({ total_count: 1, runners: [{ id: 2, name: "mini", os: "macOS", status: "online", busy: false, labels: [] }] });
    }
    return jsonResponse({});
  };
  const client = new GitHubClient({ getToken: () => "t", fetchImpl });
  const auth = { store, refreshProfile: async () => store.toPublic() };
  const panel = new PanelService({ auth, client, logger: null });
  const data = await panel.getRunners({ forceRefresh: true });
  assert.equal(data.totals.total, 1);
  assert.equal(data.totals.online, 1);
  assert.equal(data.repoRunners["octocat/demo"][0].name, "mini");
});

test("normalizeRepo / normalizeRunner produce stable view models", () => {
  const repo = normalizeRepo({ id: 9, full_name: "o/r", private: true, fork: false, stargazers_count: 5, forks_count: 2, default_branch: "main", pushed_at: "2026-02-01T00:00:00Z", permissions: { admin: true } });
  assert.equal(repo.owner, "o");
  assert.equal(repo.name, "r");
  assert.equal(repo.admin, true);
  assert.ok(repo.pushedAtMs > 0);
  const runner = normalizeRunner({ id: 7, name: "r1", os: "Linux", status: "online", busy: true, version: "2.321.0", runner_group_id: 2, labels: [{ name: "self-hosted" }, { name: "linux" }] }, { scope: "org", scopeKey: "acme" });
  assert.equal(runner.id, "7");
  assert.deepEqual(runner.labels, ["self-hosted", "linux"]);
  assert.equal(runner.scopeKey, "acme");
});

test("PanelService aggregates commits into UTC daily buckets and additions/deletions by week", async () => {
  const DAY = 86400000;
  const dayKey = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
  const today = dayKey(Date.now());
  const dayStart = (n) => today - n * DAY;
  const sundayOf = (ms) => ms - new Date(ms).getUTCDay() * DAY;
  const dow = (ms) => new Date(ms).getUTCDay();
  // Two days in the same GitHub week inside the 30-day window, one far outside.
  const inDayA = dayStart(2);
  const weekA = sundayOf(inDayA);
  const inDayB = weekA + ((dow(inDayA) + 1) % 7) * DAY;
  const oldDay = dayStart(40);
  const weekOld = sundayOf(oldDay);
  const daysA = new Array(7).fill(0);
  daysA[dow(inDayA)] = 2;
  daysA[dow(inDayB)] = 3;
  const daysOld = new Array(7).fill(0);
  daysOld[dow(oldDay)] = 99;
  const client = {
    _cache: new Map(),
    clearCachePrefix() {},
    lastRate: null,
    async listRepos() {
      return [normalizeRepo({ id: 1, full_name: "o/r", default_branch: "main", pushed_at: new Date().toISOString() })];
    },
    async getRepoCommitActivity() {
      return [
        { weekStart: weekA, total: 5, days: daysA },
        { weekStart: weekOld, total: 99, days: daysOld },
      ];
    },
    async getRepoContributors() {
      return [{ login: "alice", avatarUrl: "", total: 5, weeks: [{ w: weekA, a: 10, d: 4, c: 5 }, { w: weekOld, a: 900, d: 100, c: 99 }] }];
    },
    async getRepoLanguages() { return { TypeScript: 75, CSS: 25 }; },
  };
  const panel = new PanelService({ auth: { store: { isSignedIn: () => true } }, client, logger: null });
  const stats = await panel.getInsights({ repoIds: ["1"], periodDays: 30 });
  assert.equal(stats.repoCount, 1);
  assert.equal(stats.periodDays, 30);
  assert.equal(stats.series.length, 30);
  assert.equal(stats.series[0].dayStart, dayStart(29));
  assert.equal(stats.series[29].dayStart, today);
  assert.ok(stats.series.every((d) => Object.keys(d).sort().join(",") === "commits,dayStart"), "series only carries exact per-day commits");
  const byDay = new Map(stats.series.map((d) => [d.dayStart, d]));
  assert.deepEqual(byDay.get(inDayA), { dayStart: inDayA, commits: 2 });
  assert.deepEqual(byDay.get(inDayB), { dayStart: inDayB, commits: 3 });
  assert.equal(stats.series.reduce((s, d) => s + d.commits, 0), 5, "the week outside the 30-day window must be ignored");
  assert.equal(stats.totals.commits, 5);
  assert.equal(stats.weekly.length, 5);
  assert.equal(stats.weekly.reduce((s, w) => s + w.ins, 0), 10);
  assert.equal(stats.weekly.reduce((s, w) => s + w.del, 0), 4);
  assert.ok(stats.weekly.some((w) => w.weekStart === weekA && w.ins === 10 && w.del === 4));
  assert.equal(stats.totals.additions, 10);
  assert.equal(stats.totals.deletions, 4);
  assert.equal(stats.contributors[0].login, "alice");
  assert.equal(stats.contributors[0].commits, 5);
  assert.equal(stats.languages[0].name, "TypeScript");
  assert.equal(stats.languages[0].pct, 75);
});

test("tools expose panel tools as app-only and model tools to the LLM", () => {
  const model = ALL_TOOLS.filter((x) => !x._meta);
  const appOnly = ALL_TOOLS.filter((x) => x._meta?.ui?.visibility?.[0] === "app");
  assert.ok(model.some((x) => x.name === "github_list_repos"));
  assert.ok(appOnly.some((x) => x.name === "panel_get_state"));
  assert.ok(!model.some((x) => x.name.startsWith("panel_")));
});

test("panel_sign_in_token handler does not leak the token in its result", async () => {
  const handlers = createToolHandlers({
    auth: {
      store: { isSignedIn: () => true },
      async signInWithToken() { return { login: "octocat", method: "pat", scopes: ["repo"], tokenType: "classic" }; },
    },
    client: { clearCache() {} },
    panel: {},
    logger: null,
  });
  const res = await handlers.panel_sign_in_token({ token: "ghp_secret1234567" });
  const text = res.content[0].text;
  assert.ok(!text.includes("ghp_secret"), "tool result must not echo the token");
  assert.equal(JSON.parse(text).ok, true);
});

