// Build vendor/texmf-pruned/ from vendor/texmf-dist/ (hard links, so it costs
// no extra disk), leaving out what the BusyTeX engines never read at compile
// time. Prints sizes before and after by top-level folder and writes
// results/tree.json.
//
// The upstream archive is already free of doc/, source/, scripts/, bin/, tlpkg/.
// Each rule below names why the engine cannot use the files.
import { readdirSync, lstatSync, mkdirSync, linkSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(HERE, 'vendor', 'texmf-dist');
const DST = join(HERE, 'vendor', 'texmf-pruned');

// Prefix (relative to texmf-dist) -> reason.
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
  'texmf-var/': 'prebuilt formats and caches for native TeX Live; the engine uses the copies inside texlive-basic.data, and a mismatched .fmt from here would be a hazard',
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

function walk(dir, rel, out) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + ent.name : ent.name;
    if (ent.isDirectory()) walk(join(dir, ent.name), r, out);
    else if (ent.isFile()) out.push([r, lstatSync(join(dir, ent.name)).size]);
  }
  return out;
}

const files = walk(SRC, '', []);
const rule = (r) => Object.keys(RULES).find(p => r === p || r.startsWith(p));
const top = (r) => r.includes('/') ? r.slice(0, r.indexOf('/') + 1) : r;
const sum = (list) => list.reduce((a, [, s]) => a + s, 0);

const byTop = {};
const removedBy = {};
const kept = [];
for (const f of files) {
  const t = top(f[0]);
  byTop[t] ||= { beforeBytes: 0, beforeFiles: 0, afterBytes: 0, afterFiles: 0 };
  byTop[t].beforeBytes += f[1]; byTop[t].beforeFiles++;
  const r = rule(f[0]);
  if (r) { removedBy[r] ||= { bytes: 0, files: 0, reason: RULES[r] }; removedBy[r].bytes += f[1]; removedBy[r].files++; }
  else { kept.push(f); byTop[t].afterBytes += f[1]; byTop[t].afterFiles++; }
}
// fonts/ and tex/ split one level deeper, since they hold almost everything.
const bySub = {};
for (const f of files) {
  const m = f[0].match(/^(fonts|tex)\/[^/]+\//);
  if (!m) continue;
  bySub[m[0]] ||= { beforeBytes: 0, afterBytes: 0, beforeFiles: 0, afterFiles: 0 };
  bySub[m[0]].beforeBytes += f[1]; bySub[m[0]].beforeFiles++;
  if (!rule(f[0])) { bySub[m[0]].afterBytes += f[1]; bySub[m[0]].afterFiles++; }
}

if (existsSync(DST)) rmSync(DST, { recursive: true, force: true });
for (const [r] of kept) {
  const to = join(DST, r);
  mkdirSync(dirname(to), { recursive: true });
  linkSync(join(SRC, r), to);
}

const summary = {
  before: { bytes: sum(files), files: files.length },
  after: { bytes: sum(kept), files: kept.length },
  removedBy,
  byTop,
  fontsAndTexSubfolders: bySub,
};
mkdirSync(join(HERE, 'results'), { recursive: true });
writeFileSync(join(HERE, 'results', 'tree.json'), JSON.stringify(summary, null, 2));

const mb = (b) => (b / 1e6).toFixed(1).padStart(9) + ' MB';
console.log(`before ${mb(summary.before.bytes)} ${summary.before.files} files`);
console.log(`after  ${mb(summary.after.bytes)} ${summary.after.files} files`);
console.log('\ntop-level folder        before        after   files before/after');
for (const [t, v] of Object.entries(byTop).sort((a, b) => b[1].beforeBytes - a[1].beforeBytes))
  console.log(`${t.padEnd(22)}${mb(v.beforeBytes)}${mb(v.afterBytes)}   ${v.beforeFiles}/${v.afterFiles}`);
console.log('\nremoved:');
for (const [r, v] of Object.entries(removedBy).sort((a, b) => b[1].bytes - a[1].bytes))
  console.log(`${r.padEnd(22)}${mb(v.bytes)} ${String(v.files).padStart(6)} files  ${v.reason}`);
