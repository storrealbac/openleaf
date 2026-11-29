// Step 1 of prepare-assets. Make sure the engine build and the TeX Live tree
// archive are in the shared cache (~/.cache/texwasm-spikes/), then extract the
// tree into vendor/texmf-dist/.
//
// The cache is shared with other checkouts and agents: a file that is already
// there is reused, never downloaded again. A missing file is downloaded once to
// <file>.<pid>.part and renamed into place, so a reader never sees half a file.
//
// Usage: node scripts/fetch.mjs [--no-extract]
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BASIC_FILES, BIBER_FILES, ENGINE_CACHE_DIRS, ENGINE_FILES, ENGINE_TAG, GH, TREE_CACHE_DIR, TREE_DIST,
  TREE_FILES, TREE_TAG, VENDOR, cachedEngineFile, sha256File,
} from './lib.mjs';

async function download(url, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  const part = `${dest}.${process.pid}.part`;
  console.log(`fetch   ${url}`);
  const res = await fetch(url, { headers: { 'user-agent': 'texlive-assets' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
  if (existsSync(dest)) rmSync(part); // another process finished first
  else renameSync(part, dest);
  console.log(`done    ${dest} (${statSync(dest).size} B)`);
}

for (const f of [...ENGINE_FILES, ...BIBER_FILES, ...BASIC_FILES]) {
  const hit = cachedEngineFile(f);
  if (hit) console.log(`cached  ${hit}`);
  else await download(`${GH}/${ENGINE_TAG}/${f}`, join(ENGINE_CACHE_DIRS[0], f));
}
for (const f of TREE_FILES) {
  const dest = join(TREE_CACHE_DIR, f);
  if (existsSync(dest)) console.log(`cached  ${dest}`);
  else await download(`${GH}/${TREE_TAG}/${f}`, dest);
}

// Check the archive once per extraction; the marker records the verified hash.
const archive = join(TREE_CACHE_DIR, 'texmf-dist.tar.zst');
const expected = readFileSync(join(TREE_CACHE_DIR, 'texmf-dist.tar.zst.sha256'), 'utf8').trim().split(/\s+/)[0];
const marker = join(VENDOR, 'texmf-dist.extracted');

if (process.argv.includes('--no-extract')) process.exit(0);
if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === expected && existsSync(TREE_DIST)) {
  console.log('vendor/texmf-dist is up to date');
  process.exit(0);
}
const actual = await sha256File(archive);
if (actual !== expected) {
  console.error(`sha256 MISMATCH for ${archive}: ${actual}, expected ${expected}`);
  process.exit(1);
}
console.log(`sha256  ${actual} OK`);
rmSync(TREE_DIST, { recursive: true, force: true });
const tmp = join(VENDOR, `extract.${process.pid}.part`);
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
console.log('extracting texmf-dist (about 3.8 GB) ...');
execFileSync('tar', ['--use-compress-program=zstd -d', '-xf', archive, '-C', tmp], { stdio: 'inherit' });
renameSync(join(tmp, 'texmf-dist'), TREE_DIST);
rmSync(tmp, { recursive: true, force: true });
writeFileSync(marker, expected + '\n');
console.log('ok');
