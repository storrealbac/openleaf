import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, TREE_PRUNED, VENDOR, brotli, gzip, writeAtomic } from './lib.mjs';

const dirs = [];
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
} catch {}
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
