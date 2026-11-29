// Download the engine assets and the matching TeX Live 2026 texmf-dist tree
// into the shared cache, then extract the tree into vendor/texmf-dist/ and
// link the engine assets into vendor/engine/.
//
// Each file is fetched once, one at a time, written as <file>.part, then renamed.
// Files that already exist in the cache are reused.
//
// Usage: node scripts/fetch-tree.mjs [--no-extract]
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, symlinkSync, rmSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const CACHE = join(homedir(), '.cache', 'texwasm-spikes');
const GH = 'https://github.com/TeXlyre/texlyre-busytex-build/releases/download';

// Engine build used by texlyre-busytex v1.4.x (release "Wasm assets (texlyre-busytex v1.4.X)").
export const ENGINE_TAG = 'build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1';
export const ENGINE_FILES = [
  'busytex.js', 'busytex.wasm', 'busytex_pipeline.js', 'busytex_worker.js', 'busytex_biber.js',
  'texlive-basic.js', 'texlive-basic.data', 'texlive-basic.txt', 'versions.txt', 'texmf.cnf',
];
// Full scheme-full texmf-dist, pruned upstream of doc/ source/ scripts/ bin/ tlpkg/.
export const TREE_TAG = 'texlive-full-2026.1.0';
export const TREE_FILES = ['texmf-dist.tar.zst', 'texmf-dist.tar.zst.sha256', 'versions.txt', 'texlive-full.txt'];

async function fetchOnce(url, dest) {
  if (existsSync(dest)) {
    console.log(`cached  ${dest} (${statSync(dest).size} B)`);
    return;
  }
  mkdirSync(dirname(dest), { recursive: true });
  const part = `${dest}.part.${process.pid}`;
  console.log(`fetch   ${url}`);
  const res = await fetch(url, { headers: { 'user-agent': 'texwasm-spike' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
  if (existsSync(dest)) rmSync(part); // someone else finished first
  else renameSync(part, dest);
  console.log(`done    ${dest} (${statSync(dest).size} B)`);
}

async function sha256(file) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

const engineDir = join(CACHE, ENGINE_TAG);
const treeDir = join(CACHE, TREE_TAG);
for (const f of ENGINE_FILES) await fetchOnce(`${GH}/${ENGINE_TAG}/${f}`, join(engineDir, f));
for (const f of TREE_FILES) await fetchOnce(`${GH}/${TREE_TAG}/${f}`, join(treeDir, f));

const expected = readFileSync(join(treeDir, 'texmf-dist.tar.zst.sha256'), 'utf8').trim().split(/\s+/)[0];
const actual = await sha256(join(treeDir, 'texmf-dist.tar.zst'));
console.log(`sha256  ${actual} ${actual === expected ? 'OK' : 'MISMATCH (expected ' + expected + ')'}`);
if (actual !== expected) process.exit(1);

// Link engine assets into vendor/engine/.
const vendorEngine = join(HERE, 'vendor', 'engine');
mkdirSync(vendorEngine, { recursive: true });
for (const f of ENGINE_FILES) {
  const link = join(vendorEngine, f);
  if (!existsSync(link)) symlinkSync(join(engineDir, f), link);
}

if (process.argv.includes('--no-extract')) process.exit(0);
const out = join(HERE, 'vendor');
if (existsSync(join(out, 'texmf-dist'))) {
  console.log('vendor/texmf-dist exists, skipping extraction');
} else {
  console.log('extracting into vendor/ ...');
  execFileSync('tar', ['--use-compress-program=zstd -d', '-xf', join(treeDir, 'texmf-dist.tar.zst'), '-C', out], { stdio: 'inherit' });
}
console.log('ok');
