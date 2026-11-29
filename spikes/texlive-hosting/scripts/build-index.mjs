// Build the filename index for the pruned tree and assemble vendor/site/, the
// directory the static server serves:
//   site/index.html, site/projects/  (page and test projects, from web/ and projects/)
//   site/engine/                     (engine assets + web/static-worker.js)
//   site/texmf/                      (symlink to vendor/texmf-pruned)
//   site/index/texmf-index.txt[.gz|.br]
//
// Index format, one line per directory, like a flattened ls-R:
//   <dir relative to texmf root>\t<file>\t<file>...
// The client lowercases each name into a Map(name -> [paths]) and picks among
// duplicates with a per-format folder preference (see web/static-worker.js),
// mirroring kpathsea's search-path order for the formats the engine asks for.
import { readdirSync, mkdirSync, writeFileSync, existsSync, symlinkSync, rmSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const TREE = join(HERE, 'vendor', process.argv[2] || 'texmf-pruned');
const SITE = join(HERE, 'vendor', 'site');

const dirs = []; // [rel, [names]]
function walk(abs, rel) {
  const names = [];
  const subs = [];
  for (const ent of readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (ent.isDirectory()) subs.push(ent.name); else names.push(ent.name);
  }
  if (names.length) dirs.push([rel, names]);
  for (const s of subs) walk(join(abs, s), rel ? rel + '/' + s : s);
}
walk(TREE, '');

const text = '# texmf-index 1\n' + dirs.map(([d, n]) => [d, ...n].join('\t')).join('\n') + '\n';
const raw = Buffer.from(text);
const gz = gzipSync(raw, { level: 9 });
const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });

// Duplicate basenames (case-insensitive), the cases the resolver must break ties on.
const count = new Map();
let files = 0;
for (const [, n] of dirs) for (const f of n) { files++; const k = f.toLowerCase(); count.set(k, (count.get(k) || 0) + 1); }
const dupNames = [...count.values()].filter(c => c > 1).length;

// Same index as JSON {name: path|[paths]} for comparison: the obvious format.
const json = {};
for (const [d, n] of dirs) for (const f of n) { const p = d ? d + '/' + f : f; const k = f.toLowerCase(); json[k] = json[k] ? [].concat(json[k], p) : p; }
const jraw = Buffer.from(JSON.stringify(json));
const jgz = gzipSync(jraw, { level: 9 });
const jbr = brotliCompressSync(jraw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });

// Split by kind (the plan's fallback if one file is over 5 MB compressed):
// tex-ish inputs vs font files vs the rest.
const kind = (d) => d.startsWith('fonts/') ? 'fonts' : (d.startsWith('tex/') || d.startsWith('bibtex/') || d.startsWith('makeindex/') ? 'tex' : 'other');
const split = {};
for (const [d, n] of dirs) (split[kind(d)] ||= []).push([d, ...n].join('\t'));
const splitSizes = {};
for (const [k, lines] of Object.entries(split)) {
  const b = Buffer.from(lines.join('\n') + '\n');
  splitSizes[k] = { raw: b.length, gzip: gzipSync(b, { level: 9 }).length, brotli: brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length, dirs: lines.length };
}

// Assemble site/.
mkdirSync(join(SITE, 'index'), { recursive: true });
writeFileSync(join(SITE, 'index', 'texmf-index.txt'), raw);
writeFileSync(join(SITE, 'index', 'texmf-index.txt.gz'), gz);
writeFileSync(join(SITE, 'index', 'texmf-index.txt.br'), br);
const link = (target, at) => { if (existsSync(at) || (() => { try { return !!statSync(at, { throwIfNoEntry: false }); } catch { return false; } })()) rmSync(at, { force: true, recursive: false }); symlinkSync(target, at); };
mkdirSync(join(SITE, 'engine'), { recursive: true });
for (const f of readdirSync(join(HERE, 'vendor', 'engine'))) { try { rmSync(join(SITE, 'engine', f)); } catch {} symlinkSync(join(HERE, 'vendor', 'engine', f), join(SITE, 'engine', f)); }
for (const f of ['static-worker.js']) { try { rmSync(join(SITE, 'engine', f)); } catch {} symlinkSync(join(HERE, 'web', f), join(SITE, 'engine', f)); }
for (const f of ['index.html']) { try { rmSync(join(SITE, f)); } catch {} symlinkSync(join(HERE, 'web', f), join(SITE, f)); }
for (const [name, target] of [['texmf', TREE], ['projects', join(HERE, 'projects')]]) { try { rmSync(join(SITE, name)); } catch {} symlinkSync(target, join(SITE, name)); }
// files.json per project so the page knows what to load.
for (const p of readdirSync(join(HERE, 'projects'))) {
  const list = readdirSync(join(HERE, 'projects', p)).filter(f => f !== 'files.json');
  writeFileSync(join(HERE, 'projects', p, 'files.json'), JSON.stringify(list));
}

const result = {
  tree: TREE.slice(HERE.length + 1),
  directories: dirs.length, files, distinctNamesCaseInsensitive: count.size, namesInMoreThanOneFolder: dupNames,
  lineFormat: { raw: raw.length, gzip: gz.length, brotli: br.length },
  jsonFormat: { raw: jraw.length, gzip: jgz.length, brotli: jbr.length },
  splitByKind: splitSizes,
};
mkdirSync(join(HERE, 'results'), { recursive: true });
writeFileSync(join(HERE, 'results', 'index.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
