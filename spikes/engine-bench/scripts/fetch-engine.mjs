// Download BusyTeX engine assets into the shared cache (~/.cache/texwasm-spikes/),
// one file at a time, each once; link them into vendor/busytex/.
// Usage: node scripts/fetch-engine.mjs [--small-only] [--bundle basic|recommended|extra]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
// Pinned release: "Wasm assets (texlyre-busytex v1.4.X)", published 2026-08-14.
const TAG = 'build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1';
const BASE = `https://github.com/TeXlyre/texlyre-busytex-build/releases/download/${TAG}`;
const CACHE = path.join(os.homedir(), '.cache', 'texwasm-spikes', 'texlyre-busytex-build', TAG);
const VENDOR = path.join(ROOT, 'vendor', 'busytex');

const args = process.argv.slice(2);
const smallOnly = args.includes('--small-only');
const bundle = args.includes('--bundle') ? args[args.indexOf('--bundle') + 1] : 'recommended';

const small = [
  'busytex_pipeline.js', 'busytex_worker.js', 'busytex_biber.js', 'busytex.js',
  'texlive-basic.js.providespackage.txt', 'texlive-recommended.js.providespackage.txt',
  'texlive-extra.js.providespackage.txt', 'versions.txt', 'texmf.cnf',
  'texlive-basic.profile', 'texlive-recommended.profile', 'texlive-extra.profile',
  'texlive-basic.txt', 'texlive-recommended.txt', 'texlive-extra.txt',
];
const big = ['busytex.wasm', `texlive-${bundle}.js`, `texlive-${bundle}.data`, 'biber.js', 'biber.wasm', 'biber.data'];
const files = smallOnly ? small : [...small, ...big];

fs.mkdirSync(CACHE, { recursive: true });
fs.mkdirSync(VENDOR, { recursive: true });

async function fetchOnce(name) {
  const dest = path.join(CACHE, name);
  if (fs.existsSync(dest)) return dest;
  const part = `${dest}.${process.pid}.part`;
  const res = await fetch(`${BASE}/${name}`, { headers: { 'User-Agent': 'texwasm-bench' } });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const out = fs.createWriteStream(part);
  for await (const chunk of res.body) {
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  if (fs.existsSync(dest)) fs.unlinkSync(part); // another agent won the race
  else fs.renameSync(part, dest);
  return dest;
}

const sizes = {};
for (const name of files) {
  process.stdout.write(`${name} ... `);
  const p = await fetchOnce(name);
  const link = path.join(VENDOR, name);
  try { fs.unlinkSync(link); } catch {}
  fs.symlinkSync(p, link);
  const buf = fs.readFileSync(p);
  const raw = buf.length;
  const br = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw },
  }).length;
  const gz = zlib.gzipSync(buf, { level: 9 }).length;
  sizes[name] = { raw, brotli_q9: br, gzip_9: gz };
  console.log(`${(raw / 1e6).toFixed(2)} MB raw, ${(br / 1e6).toFixed(2)} MB brotli`);
}
const outFile = path.join(ROOT, 'results', 'assets.json');
fs.mkdirSync(path.dirname(outFile), { recursive: true });
let prev = {};
try { prev = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch {}
fs.writeFileSync(outFile, JSON.stringify({ release: TAG, base: BASE, files: { ...(prev.files || {}), ...sizes } }, null, 2));
console.log('wrote', outFile);
