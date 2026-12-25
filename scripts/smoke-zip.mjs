// Extracts dist/<name>-<version>.zip to a temp dir and runs the packaged server over stdio
// to verify the archive is self-contained (zero external deps, all files present).
// Usage: node scripts/smoke-zip.mjs   (run `npm run pack` first)
import { spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const ROOT = process.env.PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await fsp.readFile(path.join(ROOT, "plugin.json"), "utf8"));
const slug = manifest.name || "github";
const version = manifest.version || "0.1.0";
const ZIP = path.join(ROOT, "dist", `${slug}-${version}.zip`);

/* ---------- minimal ZIP reader (store/deflate, central directory) ---------- */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip archive (no end-of-central-directory record)");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("corrupt zip central directory");
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    entries.push({ name, method, compSize, rawSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  for (const e of entries) {
    const lp = e.localOffset;
    if (buf.readUInt32LE(lp) !== 0x04034b50) throw new Error(`corrupt zip local header for ${e.name}`);
    const nameLen = buf.readUInt16LE(lp + 26);
    const extraLen = buf.readUInt16LE(lp + 28);
    const body = buf.subarray(lp + 30 + nameLen + extraLen, lp + 30 + nameLen + extraLen + e.compSize);
    e.data = e.method === 0 ? body : e.method === 8 ? inflateRawSync(body) : (() => { throw new Error(`unsupported compression method ${e.method}`); })();
    if (e.data.length !== e.rawSize) throw new Error(`size mismatch for ${e.name}`);
  }
  return entries;
}

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "gh-zip-smoke-"));
const pluginRoot = path.join(tmp, slug);
for (const entry of readZip(await fsp.readFile(ZIP))) {
  const rel = entry.name.replace(/^[^/]+\//, "");
  if (!rel || rel.endsWith("/")) continue;
  if (rel.includes("..") || path.isAbsolute(rel)) throw new Error(`unsafe entry: ${entry.name}`);
  const out = path.join(pluginRoot, rel);
  await fsp.mkdir(path.dirname(out), { recursive: true });
  await fsp.writeFile(out, entry.data);
}
const dataDir = path.join(tmp, "plugin-data", slug);
await fsp.mkdir(dataDir, { recursive: true });

const child = spawn(process.execPath, [path.join(pluginRoot, "src", "server.mjs")], {
  cwd: tmp,
  env: { ...process.env, PLUGIN_ROOT: pluginRoot, PLUGIN_DATA: dataDir, LARRY_HOST_RPC_URL: "", LARRY_PLUGIN_TOKEN: "" },
  stdio: ["pipe", "pipe", "pipe"],
});
let out = "", err = "";
child.stdout.on("data", (d) => { out += d; });
child.stderr.on("data", (d) => { err += d; });
const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
const waitFor = (id, ms = 8000) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const t = setInterval(() => {
    const hit = out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((m) => m && m.id === id);
    if (hit) { clearInterval(t); resolve(hit); }
    else if (Date.now() - t0 > ms) { clearInterval(t); reject(new Error("timeout " + id + " :: " + err.slice(0, 300))); }
  }, 30);
});

send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "pack-smoke" } } });
const init = await waitFor(1);
const ep = init.result.capabilities.extensions["online.larryagent/ui"].entrypoints[0];
console.log("initialize:", init.result.serverInfo.name, init.result.serverInfo.version, "pane=", ep.id, ep.surface, "scrollable=", ep.scrollable);

send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
const tools = (await waitFor(2)).result.tools.map((t) => t.name + (t._meta?.ui?.visibility ? "[app]" : ""));
console.log("tools:", tools.join(", "));

send({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: `ui://${slug}/pane.html` } });
const res = (await waitFor(3)).result.contents[0];
console.log("pane:", res.mimeType, res.text.length, "chars, has ICONS:", res.text.includes("const ICONS ="), "no placeholder:", !res.text.includes("__ICONS_LINE__"));

send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "panel_get_state", arguments: {} } });
const state = JSON.parse((await waitFor(4)).result.content[0].text);
console.log("signed-out state:", state.mode, "auth:", JSON.stringify(state.auth));

console.log("stdout lines:", out.split("\n").filter(Boolean).length, "| stderr bytes:", err.length);
child.stdin.end();
await new Promise((r) => child.on("exit", r));
await fsp.rm(tmp, { recursive: true, force: true });
console.log("packaged server smoke OK");
