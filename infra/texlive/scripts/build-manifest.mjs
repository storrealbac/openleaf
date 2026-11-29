// Step 5 of prepare-assets. Link the engine and Biber files into the site and
// write vendor/site/manifest.json in the shared asset layout:
//   { version, engine: { dir }, core: { data, loader }, biber: { dir }, index, texmf, sizes }
// All values are URLs relative to the manifest.
//
// `version` is derived from the content of every asset (engine, Biber, core,
// index, and the tree's archive hash plus pruning rules), so it changes
// whenever any asset changes. Browser caches are keyed by it.
// `sizes` holds raw and Brotli (q11) bytes for every file except the tree's.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BIBER_FILES, ENGINE_FILES, SITE, TREE_TAG, VENDOR, cachedEngineFile, mb, sha256, sha256File, sizesOf, writeAtomic } from './lib.mjs';

function link(target, at) {
  try {
    lstatSync(at);
    rmSync(at, { force: true });
  } catch {
    // not there yet
  }
  symlinkSync(target, at);
}

for (const [dir, list] of [['engine', ENGINE_FILES], ['biber', BIBER_FILES]]) {
  mkdirSync(join(SITE, dir), { recursive: true });
  for (const f of list) {
    const src = cachedEngineFile(f);
    if (!src) throw new Error(`${f} missing from the cache; run scripts/fetch.mjs`);
    link(src, join(SITE, dir, f));
  }
}

const layout = {
  engine: { dir: 'engine/' },
  core: { data: 'core/core.data', loader: 'core/core.js' },
  biber: { dir: 'biber/' },
  index: 'index/texmf-index.txt.gz',
  texmf: 'texmf/',
};
const files = [
  ...ENGINE_FILES.map((f) => `engine/${f}`),
  layout.core.loader,
  layout.core.data,
  ...BIBER_FILES.map((f) => `biber/${f}`),
  layout.index,
];
for (const f of files) if (!existsSync(join(SITE, f))) throw new Error(`missing ${f}; run the earlier prepare-assets steps`);

const sizes = {};
const hashes = {};
for (const f of files) {
  sizes[f] = sizesOf(join(SITE, f));
  hashes[f] = await sha256File(join(SITE, f));
}
const treeStamp = readFileSync(join(VENDOR, 'texmf-pruned.stamp'), 'utf8');
const digest = sha256(JSON.stringify({ hashes, treeStamp })).slice(0, 12);
const version = `${TREE_TAG.replace('texlive-full-', 'tl')}-${digest}`;

const manifest = { version, ...layout, sizes };
writeAtomic(join(SITE, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`manifest.json version ${version}`);
for (const [f, s] of Object.entries(sizes)) console.log(`  ${f.padEnd(28)} raw ${mb(s.raw).padStart(10)}  br ${mb(s.br).padStart(10)}`);
