import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { BASIC_EXTRACTED, SITE, VENDOR, cachedEngineFile, mb, sha256, writeAtomic } from './lib.mjs';
import { extractBundle, readLoader } from './basic-bundle.mjs';

const DIST = '/texlive/texmf-dist';
const VAR = `${DIST}/texmf-var`;

export const CORE = {
  [`${VAR}/web2c/pdftex/pdflatex.fmt`]: 'pdfLaTeX format, opened by absolute path (--fmt)',
  [`${VAR}/web2c/xetex/xelatex.fmt`]: 'XeLaTeX format, opened by absolute path (--fmt)',
  [`${VAR}/web2c/luahbtex/luahblatex.fmt`]: 'LuaLaTeX (luahbtex) format, opened by absolute path (--fmt)',
  [`${DIST}/web2c/texmf.cnf`]: 'kpathsea configuration, read from TEXMFCNF=/texlive/texmf-dist/web2c',
  '/texlive/texmf.cnf': 'local kpathsea overrides of the build (TEXMFSYSVAR, TEXMFLOCAL)',
  '/texlive/texmfcnf.lua': 'the same overrides for Lua-based lookup',
  [`${VAR}/fonts/map/pdftex/updmap/pdftex.map`]: 'pdfTeX font map (updmap output, only in texmf-var); read at the first font use',
  [`${VAR}/fonts/map/dvipdfmx/updmap/kanjix.map`]: 'dvipdfmx map named in dvipdfmx.cfg (updmap output, only in texmf-var)',
  '/texlive/fonts.conf': 'fontconfig configuration (FONTCONFIG_FILE), read directly by fontconfig',
  '/etc/fonts/fonts.conf': 'fontconfig default configuration path',
  [`${VAR}/fonts/conf/`]: 'fontconfig configuration copies in texmf-var',
  '/texlive/icudt78l.dat': 'ICU data for XeTeX, opened by ICU from ICU_DATA=/texlive/',
  [`${VAR}/luatex-cache/generic/names/luaotfload-names.lua.gz`]: 'luaotfload font-name database (generated; only in texmf-var)',
  [`${VAR}/tex/generic/config/`]: 'language.dat, language.def, language.dat.lua (generated; only in texmf-var)',
  '/bin/busytex': 'the program path (argv[0]); kpathsea derives SELFAUTO* from it',
  '/etc/passwd': 'home-directory lookup for ~ in texmf.cnf paths',
};

const fallback = process.argv.includes('--fallback');
const excludes = process.argv.flatMap((a, i) => (a === '--exclude' ? [process.argv[i + 1]] : []));

const basicJs = cachedEngineFile('texlive-basic.js');
const basicData = cachedEngineFile('texlive-basic.data');
if (!basicJs || !basicData) throw new Error('texlive-basic.{js,data} missing from the cache; run scripts/fetch.mjs');
const all = extractBundle(basicJs, basicData, BASIC_EXTRACTED);

const outDir = join(SITE, 'core');
mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (f !== 'core.data' && f !== 'core.js') rmSync(join(outDir, f), { recursive: true, force: true });

let files;
if (fallback) {
  files = all.map((f) => ({ filename: f.filename, bytes: readFileSync(join(BASIC_EXTRACTED, f.filename)) }));
} else {
  const picked = all.filter((f) => Object.keys(CORE).some((p) => (p.endsWith('/') ? f.filename.startsWith(p) : f.filename === p)));
  const missing = Object.keys(CORE).filter((p) => !picked.some((f) => (p.endsWith('/') ? f.filename.startsWith(p) : f.filename === p)));
  if (missing.length) throw new Error(`not in texlive-basic: ${missing.join(', ')}`);
  files = picked
    .filter((f) => !excludes.some((x) => f.filename.startsWith(x)))
    .map((f) => ({ filename: f.filename, bytes: readFileSync(join(BASIC_EXTRACTED, f.filename)) }));
  for (const root of [DIST, VAR]) files.push({ filename: `${root}/ls-R`, bytes: Buffer.from(lsR(root, files)) });
}
files.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));

function lsR(root, list) {
  const byDir = new Map();
  for (const { filename } of list) {
    if (!filename.startsWith(`${root}/`)) continue;
    const rel = filename.slice(root.length + 1);
    const parts = rel.split('/');
    for (let i = 0; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      const name = parts[i];
      if (!byDir.has(dir)) byDir.set(dir, new Set());
      byDir.get(dir).add(name);
    }
  }
  let out = '% ls-R -- filename database for kpathsea; do not change this line.\n';
  for (const dir of [...byDir.keys()].sort()) {
    out += `\n./${dir ? `${dir}/` : ''}:\n`;
    out += [...byDir.get(dir)].sort().join('\n') + '\n';
  }
  return out;
}

let offset = 0;
const meta = [];
for (const f of files) {
  meta.push({ filename: f.filename, start: offset, end: offset + f.bytes.length });
  offset += f.bytes.length;
}
const data = Buffer.concat(files.map((f) => f.bytes));
const uuid = `sha256-${sha256(data)}`;
const dirs = [...new Set(files.flatMap((f) => {
  const parts = posix.dirname(f.filename).split('/').filter(Boolean);
  return parts.map((_, i) => `/${parts.slice(0, i + 1).join('/')}`);
}))].sort();

const provides = fallback ? readLoader(basicJs).provides.join('\n') + '\n' : '';
const loader = `${provides}${loaderSource({ dirs, files: meta, size: data.length, uuid })}`;

const writeIfChanged = (file, bytes) => {
  if (!existsSync(file) || !readFileSync(file).equals(Buffer.from(bytes))) writeAtomic(file, bytes);
};
writeIfChanged(join(outDir, 'core.data'), data);
writeIfChanged(join(outDir, 'core.js'), loader);

const report = {
  mode: fallback ? 'fallback: texlive-basic' : 'custom',
  files: files.length,
  bytes: data.length,
  excluded: excludes,
  largest: [...files].sort((a, b) => b.bytes.length - a.bytes.length).slice(0, 12).map((f) => [f.filename, f.bytes.length]),
};
mkdirSync(join(VENDOR, 'reports'), { recursive: true });
writeFileSync(join(VENDOR, 'reports', 'core.json'), JSON.stringify(report, null, 2));
console.log(`core: ${report.mode}, ${files.length} files, ${mb(data.length)} (${uuid.slice(0, 19)})`);
for (const [n, s] of report.largest) console.log(`  ${mb(s).padStart(10)}  ${n}`);
if (existsSync(join(outDir, 'core.data'))) console.log(`wrote ${join('vendor/site/core', 'core.data')} ${statSync(join(outDir, 'core.data')).size} B`);

function loaderSource({ dirs, files, size, uuid }) {
  return `// core.js: data package loader for core.data, built by infra/texlive/scripts/build-core.mjs.
// ${uuid}
var Module = typeof BusytexPipeline != 'undefined' ? BusytexPipeline : {};
if (!Module['expectedDataFileDownloads']) Module['expectedDataFileDownloads'] = 0;
Module['expectedDataFileDownloads']++;
(() => {
  var isPthread = typeof ENVIRONMENT_IS_PTHREAD != 'undefined' && ENVIRONMENT_IS_PTHREAD;
  var isWasmWorker = typeof ENVIRONMENT_IS_WASM_WORKER != 'undefined' && ENVIRONMENT_IS_WASM_WORKER;
  if (isPthread || isWasmWorker) return;
  var metadata = ${JSON.stringify({ dirs, files, remote_package_size: size, package_uuid: uuid })};
  var REMOTE_PACKAGE_BASE = 'core.data';
  var REMOTE_PACKAGE_NAME = Module['locateFile'] ? Module['locateFile'](REMOTE_PACKAGE_BASE, '') : REMOTE_PACKAGE_BASE;
  var REMOTE_PACKAGE_SIZE = metadata['remote_package_size'];

  async function fetchRemotePackage(packageName, packageSize) {
    if (!Module['dataFileDownloads']) Module['dataFileDownloads'] = {};
    var response;
    try {
      response = await fetch(packageName);
    } catch (e) {
      throw new Error('Network Error: ' + packageName, { cause: e });
    }
    if (!response.ok) throw new Error(response.status + ': ' + response.url);
    var out = new Uint8Array(packageSize);
    var loaded = 0;
    var reader = response.body.getReader();
    Module['setStatus'] && Module['setStatus']('Downloading data...');
    while (true) {
      var { done, value } = await reader.read();
      if (done) break;
      if (loaded + value.length > out.length) {
        var grown = new Uint8Array(loaded + value.length);
        grown.set(out.subarray(0, loaded));
        out = grown;
      }
      out.set(value, loaded);
      loaded += value.length;
      Module['dataFileDownloads'][packageName] = { loaded: loaded, total: packageSize };
      var totalLoaded = 0;
      var totalSize = 0;
      for (var d of Object.values(Module['dataFileDownloads'])) { totalLoaded += d.loaded; totalSize += d.total; }
      Module['setStatus'] && Module['setStatus']('Downloading data... (' + totalLoaded + '/' + totalSize + ')');
    }
    if (loaded !== packageSize) throw new Error('core.data: got ' + loaded + ' bytes, expected ' + packageSize);
    return out.buffer;
  }

  var pending = Module['getPreloadedPackage'] ? Promise.resolve(Module['getPreloadedPackage'](REMOTE_PACKAGE_NAME, REMOTE_PACKAGE_SIZE)) : fetchRemotePackage(REMOTE_PACKAGE_NAME, REMOTE_PACKAGE_SIZE);
  pending.catch(function () {}); // reported when the preRun step awaits it

  async function runWithFS(Module) {
    Module['addRunDependency']('datafile_core.data');
    for (var dir of metadata.dirs) {
      var slash = dir.lastIndexOf('/');
      Module['FS_createPath'](dir.slice(0, slash) || '/', dir.slice(slash + 1), true, true);
    }
    var bytes;
    try {
      bytes = new Uint8Array(await pending);
    } catch (e) {
      // The engine never starts without its core. In a worker, report it the way
      // busytex_worker.js reports its own failures, so the host can tell.
      if (typeof document == 'undefined' && typeof postMessage == 'function') postMessage({ exception: 'core.data download failed: ' + e });
      throw e;
    }
    for (var f of metadata.files) {
      var at = f.filename.lastIndexOf('/');
      try { Module['FS_unlink'](f.filename); } catch (e) { /* not there */ }
      Module['FS_createDataFile'](f.filename.slice(0, at) || '/', f.filename.slice(at + 1), bytes.subarray(f.start, f.end), true, true, true);
    }
    Module['removeRunDependency']('datafile_core.data');
  }

  if (Module['calledRun']) {
    runWithFS(Module);
  } else {
    if (!Module['preRun']) Module['preRun'] = [];
    Module['preRun'].push(runWithFS);
  }
})();
`;
}
