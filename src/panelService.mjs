// PanelService: builds the live data payloads behind the GitHub Third Pane.
// Everything is derived from GitHub REST responses; nothing is mocked.
// Insights are bucketed by UTC day for commits (commit_activity `days`).
// Additions/deletions stay weekly: GitHub's stats endpoints only expose weekly
// line counts, so daily buckets there would have to be invented.
// Kept lean: state = profile + repos + org membership; runners / insights are
// fetched on demand with bounded concurrency and client-side TTL caches.

import { GitHubError } from "./githubClient.mjs";

const DAY_MS = 86400000;
const WEEK_MS = 7 * DAY_MS;
const MAX_AGG_REPOS = 30;
const MAX_REPO_RUNNER_FETCH = 60;

export class PanelService {
  constructor({ auth, client, logger }) {
    this.auth = auth;
    this.client = client;
    this.logger = logger;
  }

  // UTC midnight of the calendar day containing `ms`.
  static dayKey(ms) {
    const d = new Date(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }

  // UTC midnight of the Sunday that starts the GitHub stats week containing `ms`.
  static weekKey(ms) {
    const day = PanelService.dayKey(ms);
    return day - new Date(day).getUTCDay() * DAY_MS;
  }

  async _mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    async function worker() {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }
    const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
    await Promise.all(workers);
    return out;
  }

  async _signedInOrNull() {
    if (!this.auth.store.isSignedIn()) return null;
    try {
      return await this.auth.refreshProfile();
    } catch (err) {
      if (err instanceof Error && err.message === "TOKEN_INVALID") {
        await this.auth.signOut();
        return null;
      }
      throw err;
    }
  }

  /* ---------- Lightweight state: profile + repos + org membership ---------- */

  async getState({ forceRefresh = false } = {}) {
    if (!this.auth.store.isSignedIn()) {
      return { mode: "signed_out", auth: this.auth.getStatus(), repos: [], orgs: [], error: null };
    }
    if (forceRefresh) this.client.clearCache();

    let account = null;
    let error = null;
    try {
      account = await this._signedInOrNull();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    if (!account) {
      return { mode: error ? "error" : "signed_out", auth: this.auth.getStatus(), repos: [], orgs: [], error };
    }

    let repos = [];
    let reposError = null;
    try {
      repos = await this.client.listRepos({ force: forceRefresh });
    } catch (err) {
      reposError = err instanceof Error ? err.message : String(err);
    }

    let orgs = [];
    try {
      const memberships = await this.client.listOrgMemberships();
      if (Array.isArray(memberships)) {
        orgs = memberships.map((m) => ({ login: m.login, role: m.role }));
      } else {
        orgs = (await this.client.listUserOrgs()).map((o) => ({ login: o.login, role: "" }));
      }
    } catch {
      orgs = [];
    }

    return {
      mode: "signed_in",
      auth: { ...this.auth.getStatus(), account },
      repos,
      orgs,
      rate: this.client.lastRate,
      reposError,
      error: null,
    };
  }

  /* ---------- Runners: org-scoped + repo-scoped for admin repos ---------- */

  async getRunners({ forceRefresh = false } = {}) {
    if (!(await this._signedInOrNull())) return { orgs: [], repoRunners: {}, totals: { total: 0, online: 0, offline: 0, busy: 0 } };
    if (forceRefresh) {
      this.client.clearCachePrefix("runners:");
      this.client.clearCachePrefix("runner-groups:");
    }

    const memberships = await this.client.listOrgMemberships().catch(() => null);
    const orgList = Array.isArray(memberships)
      ? memberships.map((m) => ({ login: m.login, role: m.role }))
      : (await this.client.listUserOrgs().catch(() => [])).map((o) => ({ login: o.login, role: "" }));

    const orgResults = await this._mapLimit(orgList, 4, async (org) => {
      try {
        const [runners, groups] = await Promise.all([
          this.client.listOrgRunners(org.login, { force: forceRefresh }),
          this.client.listOrgRunnerGroups(org.login),
        ]);
        return { org: org.login, role: org.role, runners, groups };
      } catch {
        return null; // token cannot read this org's runners
      }
    });

    const repos = await this.client.listRepos({ force: forceRefresh }).catch(() => []);
    const adminRepos = repos.filter((r) => r.admin).sort((a, b) => b.pushedAtMs - a.pushedAtMs).slice(0, MAX_REPO_RUNNER_FETCH);
    const repoPairs = await this._mapLimit(adminRepos, 6, async (repo) => {
      try {
        const runners = await this.client.listRepoRunners(repo.owner, repo.name, { force: forceRefresh });
        return [repo.fullName, runners];
      } catch {
        return [repo.fullName, []];
      }
    });
    const repoRunners = {};
    for (const [name, runners] of repoPairs) {
      if (runners.length) repoRunners[name] = runners;
    }

    const orgs = orgResults.filter(Boolean);
    const all = [...orgs.flatMap((o) => o.runners), ...Object.values(repoRunners).flat()];
    const totals = {
      total: all.length,
      online: all.filter((r) => r.status === "online").length,
      offline: all.filter((r) => r.status !== "online").length,
      busy: all.filter((r) => r.status === "online" && r.busy).length,
    };
    return { orgs, repoRunners, totals, rate: this.client.lastRate };
  }

  /* ---------- Repo detail: languages + repo runners + 180d insights ---------- */

  async getRepoDetail({ repoId, periodDays = 180 } = {}) {
    const repos = await this.client.listRepos().catch(() => []);
    const repo = repos.find((r) => r.id === String(repoId));
    if (!repo) throw new GitHubError("Repository not found in your account.", { status: 404 });
    const [languages, runners, insights] = await Promise.all([
      this.client.getRepoLanguages(repo.owner, repo.name),
      repo.admin ? this.client.listRepoRunners(repo.owner, repo.name).catch(() => []) : Promise.resolve([]),
      this._aggregate([repo], periodDays),
    ]);
    return { repo, languages: toLanguageList(languages), runners, insights };
  }

  /* ---------- Aggregated code stats for a repo set & window ---------- */

  async getInsights({ repoIds = [], periodDays = 180 } = {}) {
    const repos = await this.client.listRepos().catch(() => []);
    let scope = Array.isArray(repoIds) && repoIds.length ? repos.filter((r) => repoIds.includes(r.id)) : repos.slice();
    scope.sort((a, b) => b.pushedAtMs - a.pushedAtMs);
    const truncated = scope.length > MAX_AGG_REPOS;
    scope = scope.slice(0, MAX_AGG_REPOS);
    const result = await this._aggregate(scope, periodDays);
    return { ...result, truncated, rate: this.client.lastRate };
  }

  async _aggregate(repos, periodDays) {
    const days = [30, 90, 180, 365].includes(Number(periodDays)) ? Number(periodDays) : 180;
    const now = Date.now();
    const endDay = PanelService.dayKey(now);
    const startDay = endDay - (days - 1) * DAY_MS;
    // Daily commit buckets (UTC days) — GitHub's commit_activity gives 7 daily
    // counts per week, so this part is exact.
    const byDay = new Map();
    for (let i = 0; i < days; i++) {
      const d = startDay + i * DAY_MS;
      byDay.set(d, { dayStart: d, commits: 0 });
    }
    // Weekly buckets for additions/deletions, which GitHub only reports weekly
    // (stats/contributors and stats/code_frequency have no daily granularity).
    const weekCount = Math.ceil(days / 7);
    const currentWeek = PanelService.weekKey(now);
    const startWeek = currentWeek - (weekCount - 1) * WEEK_MS;
    const byWeek = new Map();
    for (let i = 0; i < weekCount; i++) {
      const w = startWeek + i * WEEK_MS;
      byWeek.set(w, { weekStart: w, ins: 0, del: 0 });
    }

    const totals = { commits: 0, additions: 0, deletions: 0 };
    const people = new Map();
    const langBytes = new Map();
    let failedRepos = 0;

    const perRepo = await this._mapLimit(repos, 4, async (repo) => {
      const [activity, contributors, languages] = await Promise.all([
        this.client.getRepoCommitActivity(repo.owner, repo.name),
        this.client.getRepoContributors(repo.owner, repo.name),
        this.client.getRepoLanguages(repo.owner, repo.name),
      ]);
      return { activity, contributors, languages };
    });

    for (const { activity, contributors, languages } of perRepo) {
      if (!activity && !contributors) { failedRepos++; continue; }
      if (activity) {
        for (const w of activity) {
          if (!w.weekStart) continue;
          const weekStartDay = PanelService.dayKey(w.weekStart);
          const wd = Array.isArray(w.days) ? w.days : [];
          for (let i = 0; i < 7; i++) {
            const n = Number(wd[i] || 0);
            if (!n) continue;
            const bucket = byDay.get(weekStartDay + i * DAY_MS);
            if (bucket) bucket.commits += n;
          }
        }
      }
      if (contributors) {
        for (const c of contributors) {
          if (!c.login) continue;
          let person = people.get(c.login);
          if (!person) {
            person = { login: c.login, avatarUrl: c.avatarUrl, commits: 0, add: 0, del: 0, buckets: new Array(12).fill(0) };
            people.set(c.login, person);
          }
          for (const w of c.weeks) {
            const wk = PanelService.weekKey(w.w);
            const bucket = byWeek.get(wk);
            if (!bucket) continue;
            person.commits += w.c;
            person.add += w.a;
            person.del += w.d;
            bucket.ins += w.a;
            bucket.del += w.d;
            const bi = Math.min(11, Math.max(0, Math.floor(((wk - startWeek) / WEEK_MS) / weekCount * 12)));
            person.buckets[bi] += w.c;
          }
        }
      }
      for (const [name, bytes] of Object.entries(languages || {})) {
        langBytes.set(name, (langBytes.get(name) || 0) + bytes);
      }
    }

    const series = [...byDay.values()].sort((a, b) => a.dayStart - b.dayStart);
    const weekly = [...byWeek.values()].sort((a, b) => a.weekStart - b.weekStart);
    for (const d of series) totals.commits += d.commits;
    for (const w of weekly) {
      totals.additions += w.ins;
      totals.deletions += w.del;
    }

    const contributors = [...people.values()]
      .filter((p) => p.commits > 0 || p.add > 0 || p.del > 0)
      .sort((a, b) => b.commits - a.commits || b.add - a.add)
      .slice(0, 30)
      .map((p) => {
        const max = Math.max(1, ...p.buckets);
        return {
          login: p.login,
          avatarUrl: p.avatarUrl,
          commits: p.commits,
          add: p.add,
          del: p.del,
          spark: p.buckets.map((v) => +(v / max).toFixed(3)),
        };
      });

    return {
      scopeIds: repos.map((r) => r.id),
      repoCount: repos.length,
      periodDays: days,
      series,
      weekly,
      totals,
      contributors,
      contributorCount: contributors.length,
      languages: toLanguageList(Object.fromEntries(langBytes)),
      failedRepos,
    };
  }
}

function toLanguageList(bytesMap) {
  const entries = Object.entries(bytesMap || {}).filter(([, v]) => Number(v) > 0);
  const total = entries.reduce((a, [, v]) => a + Number(v), 0) || 1;
  return entries
    .map(([name, bytes]) => ({ name, bytes: Number(bytes), pct: +(Number(bytes) / total * 100).toFixed(1) }))
    .sort((a, b) => b.bytes - a.bytes);
}
