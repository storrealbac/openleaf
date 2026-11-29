// Step 2 of prepare-assets. Build vendor/texmf-pruned/ from vendor/texmf-dist/
// as hard links (no extra disk), leaving out what the BusyTeX engines never
// read at compile time. Writes vendor/reports/tree.json with sizes before and
// after by top-level folder.
//
// The upstream archive is already free of doc/, source/, scripts/, bin/, tlpkg/.
// Rules and reasons come from spikes/texlive-hosting/scripts/prune.mjs and are
// kept as they were measured there.
//
// Usage: node scripts/prune.mjs [--force]
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TREE_DIST, TREE_PRUNED, VENDOR, mb, sha256 } from './lib.mjs';

/** Prefix (relative to texmf-dist) -> reason. */
export const RULES = {
  'asymptote/': 'Asymptote has no binary in the build',
  'chktex/': 'chktex config, not a TeX input',
  'hbf2gf/': 'hbf2gf tool config, no binary in the build',
  'metafont/': 'METAFONT has no binary in the build (mktexpk fails: no fork())',
  'mft/': 'mft tool config',
  'omega/': 'Omega/Aleph OCP files; no Aleph engine in the build',
  'pbibtex/': 'pBibTeX has no binary in the build',
  'psutils/': 'psutils config',
  'tex4ht/': 'data for the t4ht/tex4ht binaries, not in the build (tex/generic/tex4ht stays)',
  'texconfig/': 'texconfig tool',
  'texdoc/': 'texdoc tool',
  'texdoctk/': 'texdoctk tool',
  'texmf-var/': 'prebuilt formats and caches for native TeX Live; the formats, font maps and caches the engine needs come from the core bundle, which takes them from the engine build itself (a native .fmt here would not load)',
  'ttf2pk/': 'ttf2pk tool config',
  'xdvi/': 'xdvi viewer config',
  'xindy/': 'xindy has no binary in the build',
  'ls-R': 'kpathsea database for native TeX Live; replaced by our index',
  'fonts/afm/': 'Adobe font metrics: read by fontinst/afm2tfm, not by pdfTeX, XeTeX, LuaTeX or xdvipdfmx',
  'fonts/source/': 'METAFONT sources; only mktexpk would read them and it cannot run',
  'fonts/ovp/': 'Omega virtual property lists (source form)',
  'fonts/ovf/': 'Omega virtual fonts; no Aleph engine',
  'tex/context/': 'ConTeXt needs luametatex/mtxrun, not in the build',
  'tex/latex-dev/': 'LaTeX pre-release; same file names as tex/latex/base would shadow the real kernel files in a flat index',
};

const SRC_MARKER = join(VENDOR, 'texmf-dist.extracted');
const STAMP = join(VENDOR, 'texmf-pruned.stamp');
const stamp = sha256(JSON.stringify(RULES) + (existsSync(SRC_MARKER) ? readFileSync(SRC_MARKER, 'utf8') : ''));
if (!process.argv.includes('--force') && existsSync(STAMP) && readFileSync(STAMP, 'utf8') === stamp) {
  console.log('vendor/texmf-pruned is up to date');
  process.exit(0);
}

function walk(dir, rel, out) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) walk(join(dir, ent.name), r, out);
    else if (ent.isFile()) out.push([r, lstatSync(join(dir, ent.name)).size]);
  }
  return out;
}

const files = walk(TREE_DIST, '', []);
const rule = (r) => Object.keys(RULES).find((p) => r === p || r.startsWith(p));
const top = (r) => (r.includes('/') ? r.slice(0, r.indexOf('/') + 1) : r);
const sum = (list) => list.reduce((a, [, s]) => a + s, 0);

const byTop = {};
const removedBy = {};
const kept = [];
for (const f of files) {
  const t = top(f[0]);
  byTop[t] ||= { beforeBytes: 0, beforeFiles: 0, afterBytes: 0, afterFiles: 0 };
  byTop[t].beforeBytes += f[1];
  byTop[t].beforeFiles++;
  const r = rule(f[0]);
  if (r) {
    removedBy[r] ||= { bytes: 0, files: 0, reason: RULES[r] };
    removedBy[r].bytes += f[1];
    removedBy[r].files++;
  } else {
    kept.push(f);
    byTop[t].afterBytes += f[1];
    byTop[t].afterFiles++;
  }
}

const tmp = `${TREE_PRUNED}.${process.pid}.part`;
rmSync(tmp, { recursive: true, force: true });
for (const [r] of kept) {
  const to = join(tmp, r);
  mkdirSync(dirname(to), { recursive: true });
  linkSync(join(TREE_DIST, r), to);
}
rmSync(TREE_PRUNED, { recursive: true, force: true });
renameSync(tmp, TREE_PRUNED);
writeFileSync(STAMP, stamp);

const summary = {
  before: { bytes: sum(files), files: files.length },
  after: { bytes: sum(kept), files: kept.length },
  removedBy,
  byTop,
};
mkdirSync(join(VENDOR, 'reports'), { recursive: true });
writeFileSync(join(VENDOR, 'reports', 'tree.json'), JSON.stringify(summary, null, 2));

console.log(`before ${mb(summary.before.bytes)} ${summary.before.files} files`);
console.log(`after  ${mb(summary.after.bytes)} ${summary.after.files} files`);
for (const [r, v] of Object.entries(removedBy).sort((a, b) => b[1].bytes - a[1].bytes)) {
  console.log(`  removed ${r.padEnd(16)} ${mb(v.bytes).padStart(11)} ${String(v.files).padStart(6)} files`);
}
