// Builds libs/compiler-busytex/vendor/assets/, a local TeX asset folder in the
// plan's manifest layout, for this package's own tests. Reuses what the M0
// spikes downloaded into ~/.cache/texwasm-spikes/ and downloads nothing.
//
//   vendor/texmf-dist/            the TeX Live 2026 tree, extracted once from the cached archive
//   vendor/assets/manifest.json
//   vendor/assets/engine/         busytex.{js,wasm}, busytex_pipeline.js, busytex_biber.js
//   vendor/assets/core/           core.js + core.data (TeXlyre's texlive-basic bundle, renamed)
//   vendor/assets/biber/          biber.{js,wasm,data}
//   vendor/assets/index/          texmf-index.txt.gz (one line per folder: dir\tfile\tfile...)
//   vendor/assets/texmf/          -> ../texmf-dist
//
// Idempotent: the tree is extracted only when missing, the index is rebuilt only
// when missing. Every file it writes goes to <file>.part first, then is renamed.
//
// Usage: node scripts/dev-assets.mjs
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const VENDOR = join(PKG, 'vendor');
const SITE = join(VENDOR, 'assets');
const TREE = join(VENDOR, 'texmf-dist');
const CACHE = join(homedir(), '.cache', 'texwasm-spikes');

const ENGINE_TAG = 'build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1';
const TREE_TAG = 'texlive-full-2026.1.0';
// The engine files live in two cache folders (engine-bench and texlive-hosting spikes).
const ENGINE_DIRS = [join(CACHE, ENGINE_TAG), join(CACHE, 'texlyre-busytex-build', ENGINE_TAG)];

/** Pruning rules from spikes/texlive-hosting/scripts/prune.mjs: folders no engine in the build reads. */
const PRUNE = [
  'asymptote/', 'chktex/', 'hbf2gf/', 'metafont/', 'mft/', 'omega/', 'pbibtex/', 'psutils/', 'tex4ht/',
  'texconfig/', 'texdoc/', 'texdoctk/', 'texmf-var/', 'ttf2pk/', 'xdvi/', 'xindy/', 'ls-R',
  'fonts/afm/', 'fonts/source/', 'fonts/ovp/', 'fonts/ovf/', 'tex/context/', 'tex/latex-dev/',
];

function cached(name) {
  for (const dir of ENGINE_DIRS) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  throw new Error(`${name} is not in ${ENGINE_DIRS.join(' or ')}; run the M0 spikes' fetch scripts first`);
}

function link(target, at) {
  mkdirSync(dirname(at), { recursive: true });
  try {
    lstatSync(at);
    rmSync(at, { force: true });
  } catch {
    // absent
  }
  symlinkSync(target, at);
}

function writeAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.part`, data);
  renameSync(`${path}.part`, path);
}

// 1. The tree.
if (!existsSync(TREE)) {
  const archive = join(CACHE, TREE_TAG, 'texmf-dist.tar.zst');
  if (!existsSync(archive)) throw new Error(`${archive} is missing`);
  const part = join(VENDOR, 'texmf-extract.part');
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  console.log(`extracting ${archive} (3.7 GB) ...`);
  execFileSync('tar', ['--use-compress-program=zstd -d', '-xf', archive, '-C', part], { stdio: 'inherit' });
  renameSync(join(part, 'texmf-dist'), TREE);
  rmSync(part, { recursive: true, force: true });
}

// 2. Engine, core and biber files, linked from the cache under the manifest's names.
const files = {
  'engine/busytex.js': cached('busytex.js'),
  'engine/busytex.wasm': cached('busytex.wasm'),
  'engine/busytex_pipeline.js': cached('busytex_pipeline.js'),
  'engine/busytex_biber.js': cached('busytex_biber.js'),
  'core/core.js': cached('texlive-basic.js'),
  'core/core.data': cached('texlive-basic.data'),
  'biber/biber.js': cached('biber.js'),
  'biber/biber.wasm': cached('biber.wasm'),
  'biber/biber.data': cached('biber.data'),
};
for (const [at, target] of Object.entries(files)) link(target, join(SITE, at));
link(TREE, join(SITE, 'texmf'));

// 3. The filename index over the pruned tree.
const indexPath = join(SITE, 'index', 'texmf-index.txt.gz');
if (!existsSync(indexPath)) {
  const lines = [];
  const walk = (abs, rel) => {
    const names = [];
    const subs = [];
    for (const ent of readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (PRUNE.some((p) => r === p || `${r}/` === p || r.startsWith(p))) continue;
      if (ent.isDirectory()) subs.push(ent.name);
      else names.push(ent.name);
    }
    if (names.length) lines.push([rel, ...names].join('\t'));
    for (const s of subs) walk(join(abs, s), rel ? `${rel}/${s}` : s);
  };
  walk(TREE, '');
  writeAtomic(indexPath, gzipSync(Buffer.from(`# texmf-index 1\n${lines.join('\n')}\n`), { level: 9 }));
  console.log(`index: ${lines.length} folders`);
}

// 4. manifest.json. Sizes: raw bytes and Brotli q9 for the files every visit loads.
const sizesPath = join(VENDOR, 'sizes.json');
const sizeKey = (f) => `${f}:${statSync(join(SITE, f)).size}`;
let sizes = existsSync(sizesPath) ? JSON.parse(readFileSync(sizesPath, 'utf8')) : {};
const sized = [...Object.keys(files), 'index/texmf-index.txt.gz'];
if (sized.some((f) => sizes[f]?.key !== sizeKey(f))) {
  sizes = {};
  for (const f of sized) {
    const raw = readFileSync(join(SITE, f));
    const br = f.endsWith('.gz') ? raw.length : brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }).length;
    sizes[f] = { key: sizeKey(f), raw: raw.length, br };
  }
  writeAtomic(sizesPath, JSON.stringify(sizes, null, 2));
}
const hash = createHash('sha256');
for (const f of sized) hash.update(`${f}:${sizes[f].raw}\n`);
hash.update(readFileSync(indexPath));
const manifest = {
  version: `dev-${hash.digest('hex').slice(0, 12)}`,
  engine: { dir: 'engine/' },
  core: { data: 'core/core.data', loader: 'core/core.js' },
  biber: { dir: 'biber/' },
  index: 'index/texmf-index.txt.gz',
  texmf: 'texmf/',
  sizes: Object.fromEntries(sized.map((f) => [f, { raw: sizes[f].raw, br: sizes[f].br }])),
};
writeAtomic(join(SITE, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`assets ready in ${SITE} (version ${manifest.version})`);
