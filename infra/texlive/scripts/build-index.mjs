// Step 3 of prepare-assets. Write the filename index of the pruned tree and
// link the tree into the site:
//   vendor/site/index/texmf-index.txt.gz   gzip -9 of the line format below
//   vendor/site/texmf/                     symlink to vendor/texmf-pruned/
//
// Index format (from spikes/texlive-hosting), one line per directory, like a
// flattened ls-R, after a "# texmf-index 1" header line:
//   <dir relative to the texmf root>\t<file>\t<file>...
// The client lowercases each name into Map(name -> [paths]) and breaks ties
// between duplicates with a per-format folder preference.
//
// The file is stored gzip-compressed and the client decompresses it with
// DecompressionStream, so no Content-Encoding header is involved.
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, TREE_PRUNED, VENDOR, brotli, gzip, writeAtomic } from './lib.mjs';

const dirs = []; // [rel, [names]]
function walk(abs, rel) {
  const names = [];
  const subs = [];
  for (const ent of readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (ent.isDirectory()) subs.push(ent.name);
    else names.push(ent.name);
  }
  if (names.length) dirs.push([rel, names]);
  for (const s of subs) walk(join(abs, s), rel ? `${rel}/${s}` : s);
}
walk(TREE_PRUNED, '');

const text = `# texmf-index 1\n${dirs.map(([d, n]) => [d, ...n].join('\t')).join('\n')}\n`;
const raw = Buffer.from(text);
// gzip's header carries no timestamp from zlib, so equal input gives equal bytes.
const gz = gzip(raw);

const count = new Map();
let files = 0;
for (const [, n] of dirs) {
  for (const f of n) {
    files++;
    const k = f.toLowerCase();
    count.set(k, (count.get(k) || 0) + 1);
  }
}

writeAtomic(join(SITE, 'index', 'texmf-index.txt.gz'), gz);

const texmfLink = join(SITE, 'texmf');
try {
  lstatSync(texmfLink);
  rmSync(texmfLink, { recursive: false, force: true });
} catch {
  // not there yet
}
mkdirSync(SITE, { recursive: true });
symlinkSync('../texmf-pruned', texmfLink);

const result = {
  directories: dirs.length,
  files,
  distinctNamesCaseInsensitive: count.size,
  namesInMoreThanOneFolder: [...count.values()].filter((c) => c > 1).length,
  raw: raw.length,
  gzip: gz.length,
  brotli: brotli(raw).length,
};
mkdirSync(join(VENDOR, 'reports'), { recursive: true });
writeFileSync(join(VENDOR, 'reports', 'index.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
