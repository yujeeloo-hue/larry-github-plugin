// Builds a clean cross-platform ZIP archive (`dist/<name>-<version>.zip`)
// containing only runtime plugin bundle files with POSIX `/` entry paths.
// Usage: node scripts/pack.mjs   (runs scripts/check-bundle.mjs first)

import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const ROOT = process.env.PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

execFileSync(process.execPath, [path.join(ROOT, "scripts", "check-bundle.mjs")], { stdio: "inherit" });

const manifest = JSON.parse(await readFile(path.join(ROOT, "plugin.json"), "utf8"));
const slug = manifest.name || "github";
const version = manifest.version || "0.1.0";

const INCLUDE_FILES = ["plugin.json", "la-plugin.json", "mcp_config.json", "package.json"];
const INCLUDE_DIRS = ["assets", "src", "ui", "skills", "rules"];

async function walkFiles(relDir, out) {
  const fullDir = path.join(ROOT, relDir);
  let entries;
  try {
    entries = await readdir(fullDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.name === ".DS_Store" || e.name === "Thumbs.db") continue;
    const rel = `${relDir}/${e.name}`;
    if (e.isDirectory()) await walkFiles(rel, out);
    else if (e.isFile()) out.push(rel);
  }
}

const files = [];
for (const f of INCLUDE_FILES) {
  await stat(path.join(ROOT, f));
  files.push(f);
}
for (const d of INCLUDE_DIRS) {
  await walkFiles(d, files);
}

/* ---------- minimal ZIP writer (store/deflate, UTF-8 names) ---------- */
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTimeDate(date) {
  const d = date instanceof Date ? date : new Date();
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const year = Math.max(1980, d.getFullYear()) - 1980;
  const dt = ((year & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date: dt };
}

function buildZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = entry.data;
    const compressed = deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const body = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const { time, date } = dosTimeDate(entry.mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

const zipEntries = [];
for (const rel of files) {
  const full = path.join(ROOT, rel);
  const [data, st] = await Promise.all([readFile(full), stat(full)]);
  zipEntries.push({ name: `${slug}/${rel}`, data, mtime: st.mtime });
}

const outDir = path.join(ROOT, "dist");
await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `${slug}-${version}.zip`);
const zipBuf = buildZip(zipEntries);
await writeFile(outFile, zipBuf);

console.log(`Packed ${path.relative(ROOT, outFile)} (${zipEntries.length} files, ${(zipBuf.length / 1024).toFixed(1)} KiB)`);
console.log(zipEntries.map((e) => `  ${e.name}`).join("\n"));
