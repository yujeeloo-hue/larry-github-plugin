import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html = fs.readFileSync(new URL("../ui/pane.html", import.meta.url), "utf8");
const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];

function extractObject(section) {
  // Evaluate the STR.zh / STR.en literal safely.
  const m = new RegExp(`${section}:\\s*(\\{[\\s\\S]*?\\n\\s*\\}),`, "m").exec(script);
  assert.ok(m, `STR.${section} block not found`);
  return new Function(`return (${m[1]});`)();
}
const zh = extractObject("zh");
const en = extractObject("en");

test("pane i18n: zh and en dictionaries have the same key set (en may add plural-only forms)", () => {
  const zk = Object.keys(zh).sort();
  const ek = Object.keys(en).sort();
  const missingInEn = zk.filter((k) => !(k in en));
  // English has plural-only forms (*.one) that Chinese does not need.
  const missingInZh = ek.filter((k) => !(k in zh) && !k.endsWith(".one"));
  assert.deepEqual(missingInEn, [], "keys missing in STR.en");
  assert.deepEqual(missingInZh, [], "keys missing in STR.zh");
  assert.ok(zk.length > 100, "dictionary looks too small: " + zk.length);
});

test("pane i18n: placeholder tokens match between zh and en for each key", () => {
  const problems = [];
  for (const k of Object.keys(zh)) {
    if (!(k in en)) continue;
    const a = (String(zh[k]).match(/\{[a-z0-9_]+\}/g) || []).sort().join(",");
    const b = (String(en[k]).match(/\{[a-z0-9_]+\}/g) || []).sort().join(",");
    if (a !== b) problems.push(`${k}: zh{${a}} vs en{${b}}`);
  }
  assert.deepEqual(problems, []);
});

test("pane i18n: every t('literal') key exists in both dictionaries", () => {
  const keys = new Set([...script.matchAll(/\bt\('([a-z0-9_.]+)'/g)].map((m) => m[1]));
  const missing = [...keys].filter((k) => !(k in zh) && !(k in en));
  // Dynamic families like 'runner.' / 'sort.' / 'tab.' are built at runtime; ignore bare prefixes ending with '.'
  const realMissing = missing.filter((k) => !k.endsWith("."));
  assert.deepEqual(realMissing, [], "t() keys missing from dictionaries");
});

test("pane: all visible chrome copy is routed through STR (zh has CJK, en does not)", () => {
  const enWithCjk = Object.entries(en).filter(([, v]) => /[\u4e00-\u9fff]/.test(String(v)));
  assert.deepEqual(enWithCjk.map(([k]) => k), [], "English dictionary must not contain CJK");
  // Outside the dictionaries only two intentional bilingual data helpers may contain CJK:
  // fmtDate's 月/日 suffix and PERIODS labels ({zh, en} pairs).
  const start = script.indexOf("const STR = {");
  const end = script.indexOf("const MONTHS_EN");
  const outside = script.slice(0, start) + script.slice(end);
  const allowed = (l) => /function fmtDate\(d\)/.test(l) || /\{ value: \d+, label: \{ zh:/.test(l);
  const cjkLines = outside.split("\n").filter((l) => /[\u4e00-\u9fff]/.test(l) && !allowed(l));
  assert.deepEqual(cjkLines, [], "CJK text leaked outside the i18n dictionary");
});

test("pane: theme tokens define both light and dark palettes", () => {
  assert.match(html, /:root,\s*:root\[data-theme="light"\]\{/);
  assert.match(html, /:root\[data-theme="dark"\]\{/);
  assert.match(html, /--canvas:#ffffff/);
  assert.match(html, /--canvas:#0d1117/);
});

test("pane: no bundled account, token or OAuth client id", () => {
  assert.ok(!/octo-dev|octocat/i.test(html));
  assert.ok(!/ghp_[A-Za-z0-9]{10,}/.test(html));
  assert.ok(!/Iv1\.[A-Za-z0-9]{8,}/.test(html));
  assert.ok(!/CLIENT_ID\s*=\s*["'][^"']+["']/.test(script));
});

test("pane: MCP App bridge calls only app-only panel_* tools and ui/*", () => {
  const called = [...script.matchAll(/appCall\('([a-z0-9_]+)'/g)].map((m) => m[1]);
  assert.ok(called.length > 0);
  assert.ok(called.every((n) => n.startsWith("panel_")), "unexpected tool called: " + called.filter((n) => !n.startsWith("panel_")));
  const rpcMethods = [...script.matchAll(/hostRpc\('([a-z0-9/._-]+)'/g)].map((m) => m[1]);
  const allowedRpc = new Set(["tools/call", "ui/open-link", "ui/initialize"]);
  assert.ok(rpcMethods.every((m) => allowedRpc.has(m)), "unexpected hostRpc method: " + rpcMethods.filter((m) => !allowedRpc.has(m)));
  // tools/call is the transport used by appCall and must only be used for panel_* tools.
  assert.match(script, /async function appCall\(name, args = \{\}, timeoutMs = \d+\)\{[\s\S]{0,80}hostRpc\('tools\/call'/);
});

test("pane: renders both themes and languages from host context (live updates)", () => {
  assert.match(script, /host-context-changed/);
  assert.match(script, /ctx\.theme === 'light' \|\| ctx\.theme === 'dark'/);
  assert.match(script, /ctx\.locale \|\| ctx\.language/);
  assert.match(script, /ui\/initialize/);
  assert.match(script, /ui\/notifications\/initialized/);
});

test("pane: errorBanner renders nothing when there is no error message", () => {
  // Regression: renderRepoArea() always calls errorBanner(state.reposError, 'retry-state').
  // reposError is null on a healthy signed-in load, and the banner used to fall back to
  // t('error.load_title') ("Failed to load") — showing an error card above a perfectly
  // healthy repo list. An empty message must produce no markup at all.
  const start = script.indexOf("function errorBanner(");
  assert.ok(start > 0, "errorBanner not found");
  const end = script.indexOf("\n}", start);
  const fnSource = script.slice(start, end + 2);
  const iconSource = /function icon\([^)]*\)\{[\s\S]*?\n\}/.exec(script)?.[0] ?? "";
  assert.ok(iconSource, "icon() not found");
  const escSource = /function esc\([^)]*\)\{[\s\S]*?\n\}/.exec(script)?.[0] ?? "";
  assert.ok(escSource, "esc() not found");
  const build = new Function(
    "t",
    "ICONS",
    `${escSource}\n${iconSource}\n${fnSource}\nreturn errorBanner;`,
  );
  const errorBanner = build(
    (k) => (k === "error.load_title" ? "Failed to load" : k),
    { alert: { w: 16, h: 16, d: "" } },
  );
  assert.equal(errorBanner(null, "retry-state"), "");
  assert.equal(errorBanner("", "retry-state"), "");
  assert.equal(errorBanner(undefined), "");
  const withMsg = errorBanner("boom", "retry-state");
  assert.match(withMsg, /login-error/);
  assert.match(withMsg, />boom</);
  assert.doesNotMatch(withMsg, /Failed to load/);
  assert.match(withMsg, /data-act="retry-state"/);
});

test("pane: avatars render the real GitHub avatar with an initials fallback", () => {
  const start = script.indexOf("/* ---------- Avatars ---------- */");
  assert.ok(start > 0, "avatars section not found");
  const end = script.indexOf("/* ---------- Shared bits ---------- */", start);
  const section = script.slice(start, end);
  const escSource = /function esc\([^)]*\)\{[\s\S]*?\n\}/.exec(script)?.[0] ?? "";
  const attrSource = /function attr\([^)]*\)\{[\s\S]*?\n\}/.exec(script)?.[0] ?? "";
  assert.ok(escSource && attrSource, "esc()/attr() not found");
  const build = new Function(
    `${escSource}\n${attrSource}\n${section}\nreturn { avatarHtml, safeAvatarUrl };`,
  );
  const { avatarHtml, safeAvatarUrl } = build();
  const real = "https://avatars.githubusercontent.com/u/583231?v=4";

  const withAvatar = avatarHtml("someuser", 24, real);
  assert.match(withAvatar, /<img class="avatar-img" src="https:\/\/avatars\.githubusercontent\.com\/u\/583231\?v=4"/);
  assert.match(withAvatar, /width="24" height="24"/);
  assert.match(withAvatar, /alt=""/);
  // Initials stay underneath as the fallback when the image fails to load.
  assert.match(withAvatar, /<span class="avatar" [^>]*>SO<\/span><img/);

  // Missing or untrusted avatar URLs never produce an <img>.
  for (const bad of [undefined, "", "http://avatars.githubusercontent.com/u/1", "https://evil.example/u/1", "https://avatars.githubusercontent.com.evil.example/u/1", "javascript:alert(1)"]) {
    assert.equal(safeAvatarUrl(bad), "", `should reject ${bad}`);
    const htmlOut = avatarHtml("someuser", 24, bad);
    assert.doesNotMatch(htmlOut, /<img/);
    assert.match(htmlOut, />SO<\/span>/);
  }
  // The real URL protocol-relative form is rejected; https + exact host is kept.
  assert.equal(safeAvatarUrl("//avatars.githubusercontent.com/u/1"), "");
  assert.equal(safeAvatarUrl(real), real);
});

test("pane charts: daily series render per-day bars, month labels and one hover overlay", () => {
  const start = script.indexOf("/* ---------- Charts ---------- */");
  const end = script.indexOf("function sparkSvg(", start);
  assert.ok(start > 0 && end > start, "charts section not found");
  const section = script.slice(start, end);
  const build = new Function(
    "t", "fmt", "esc", "attr", "niceMax", "monthShort", "fmtDate",
    `${section}\nreturn { buildCommitChart, buildDiffChart, chartTips };`,
  );
  const t = (k, vars) => k + (vars ? " " + Object.entries(vars).map(([a, b]) => a + "=" + b).join(" ") : "");
  const fmt = (n) => String(n);
  const esc = (s) => String(s);
  const attr = (s) => String(s);
  const niceMax = (v) => Math.max(1, v);
  const monthShort = (d) => "M" + (d.getUTCMonth() + 1);
  const fmtDate = (d) => d.toISOString().slice(0, 10);
  const { buildCommitChart, buildDiffChart, chartTips } = build(t, fmt, esc, attr, niceMax, monthShort, fmtDate);
  const day = (i) => new Date(Date.UTC(2026, 0, 1) + i * 86400000);

  const daily = Array.from({ length: 365 }, (_, i) => ({ date: day(i), commits: i % 7 === 0 ? 3 : 0 }));
  const svg = buildCommitChart(daily);
  assert.match(svg, /aria-label="chart\.commit_aria"/);
  assert.match(svg, /data-chart-id="commit-1"/);
  assert.equal((svg.match(/class="bar-commit"/g) || []).length, 53);
  assert.equal((svg.match(/class="hit"/g) || []).length, 1, "dense charts use one hover overlay, not one hit rect per day");
  assert.equal((svg.match(/class="hover-col"/g) || []).length, 1);
  const widths = [...svg.matchAll(/class="bar-commit"[^>]*width="([\d.]+)"/g)].map((m) => Number(m[1]));
  assert.equal(widths.length, 53);
  assert.ok(widths.every((w) => w > 0 && w < 2), "365 daily bars stay inside their ~1.6px slots");
  const labels = [...svg.matchAll(/text-anchor="middle">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(labels, ["M1", "M2", "M3", "M4", "M5", "M6", "M7", "M8", "M9", "M10", "M11", "M12"]);
  const tips = chartTips.get("commit-1");
  assert.equal(tips.length, 365);
  assert.equal(tips[0].split("\n").length, 2, "daily commit tooltips carry only exact per-day commits");
  assert.equal(tips[0].split("\n")[0], "2026-01-01");
  assert.match(tips[0], /chart\.commit_tip_count n=3/);

  buildCommitChart(daily.slice(0, 30));
  assert.equal(chartTips.get("commit-2").length, 30);

  const weekly = Array.from({ length: 26 }, (_, i) => ({ date: new Date(Date.UTC(2025, 6, 6) + i * 7 * 86400000), ins: 5, del: 2 }));
  const weeklySvg = buildDiffChart(weekly);
  assert.match(weeklySvg, /data-chart-id="diff-3"/);
  assert.equal((weeklySvg.match(/class="bar-add"/g) || []).length, 26);
  assert.equal(chartTips.get("diff-3").length, 26);
  assert.match(chartTips.get("diff-3")[0], /^chart\.week_tip_title date=/);
});

test("pane: chart date helpers format UTC calendar days", () => {
  assert.match(script, /function monthShort\(d\)\{[^\n]*getUTCMonth\(\)/);
  assert.match(script, /function fmtDate\(d\)\{[^\n]*getUTCDate\(\)/);
});
