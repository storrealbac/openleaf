#!/usr/bin/env node
// WRITTEN, NEVER RUN. Checks the output of build.sh without a browser:
//   node infra/engine-build/check-output.mjs <out folder> [--stock <folder>] [--no-brotli] [--no-compile]
//
// <out folder>  build.sh's $WORK/out (busytex.wasm, busytex.js, busytex_pipeline.js, texlive-basic.js, ...)
// --stock       a folder holding today's engine (busytex.wasm of release
//               build_wasm_46ebb62..._31802832436_1), to compare imports and string counts with.
//               Default: $TEXWASM_CACHE or ~/.cache/texwasm-spikes, folder of that release, if present.
// --no-brotli   skip the Brotli sizes (q11 on 30 MB takes a minute or two)
// --no-compile  skip WebAssembly.compile (it validates the module; uses a few hundred MB of memory)
//
// It proves, from the files alone:
//   1. busytex.wasm is a valid WebAssembly module with one memory of the build's limits (what
//      libs/compiler-busytex/src/engine-patch.ts expects), its exports and imports;
//   2. pdfTeX and XeTeX are in it, LuaHBTeX, Lua, MPlib, zziplib, luaharfbuzz are not (string search:
//      the module has no name section, so only string literals in its data can be searched; every
//      string below was checked present in today's stock engine on 2026-11-30);
//   3. the applet list compiled into busytex.c has no luatex/luahbtex;
//   4. busytex_pipeline.js has no LuaTeX driver; busytex.js still has the two texts engine-patch.ts patches;
//   5. texlive-basic.js packs pdflatex.fmt and xelatex.fmt and no luahblatex.fmt;
//   6. sizes, raw and Brotli (q11, window 24, as infra/texlive/scripts/lib.mjs), against today's figures
//      (infra/texlive/SIZES.md and infra/engine-build/README.md).
// Exit code 0 when every hard check passes, 1 otherwise. Warnings do not fail.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

const STOCK_TAG = 'build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const out = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--stock');
if (!out) {
  console.error('usage: node check-output.mjs <out folder> [--stock <folder>] [--no-brotli] [--no-compile]');
  process.exit(2);
}
const cache = process.env.TEXWASM_CACHE || join(homedir(), '.cache', 'texwasm-spikes');
const stockDir = opt('--stock') ?? [join(cache, STOCK_TAG), join(cache, 'texlyre-busytex-build', STOCK_TAG)].find((d) => existsSync(join(d, 'busytex.wasm'))) ?? null;

let failures = 0;
let warnings = 0;
const ok = (msg) => console.log(`  ok    ${msg}`);
const fail = (msg) => { failures++; console.log(`  FAIL  ${msg}`); };
const warn = (msg) => { warnings++; console.log(`  warn  ${msg}`); };
const info = (msg) => console.log(`        ${msg}`);
const section = (title) => console.log(`\n== ${title}`);
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
const pct = (a, b) => `${a >= b ? '+' : ''}${(((a - b) / b) * 100).toFixed(1)} %`;

// ---------------------------------------------------------------- files
section(`files in ${out}`);
const ENGINE = ['busytex.js', 'busytex.wasm', 'busytex_pipeline.js', 'busytex_worker.js', 'busytex_biber.js'];
const BIBER = ['biber.js', 'biber.wasm', 'biber.data'];
const BASIC = ['texlive-basic.js', 'texlive-basic.data'];
for (const f of [...ENGINE, ...BIBER, ...BASIC]) {
  if (existsSync(join(out, f))) ok(`${f} (${statSync(join(out, f)).size.toLocaleString('en')} B)`);
  else fail(`${f} missing`);
}
if (failures) {
  console.log(`\n${failures} failure(s): stopping, the rest needs these files.`);
  process.exit(1);
}

const wasm = readFileSync(join(out, 'busytex.wasm'));
const js = readFileSync(join(out, 'busytex.js'), 'utf8');
const pipelineJs = readFileSync(join(out, 'busytex_pipeline.js'), 'utf8');
const basicJs = readFileSync(join(out, 'texlive-basic.js'), 'utf8');
const stockWasm = stockDir ? readFileSync(join(stockDir, 'busytex.wasm')) : null;
info(stockDir ? `stock engine for comparison: ${stockDir}` : 'no stock engine found (pass --stock <folder>): comparisons skipped');

// ---------------------------------------------------------------- wasm structure
function leb(buf, at) {
  let value = 0;
  let shift = 0;
  let i = at;
  for (;;) {
    const b = buf[i++];
    value += (b & 0x7f) * 2 ** shift;
    shift += 7;
    if (!(b & 0x80)) return { value, next: i };
  }
}
function sections(buf) {
  const list = [];
  let at = 8;
  while (at < buf.length) {
    const id = buf[at];
    const size = leb(buf, at + 1);
    list.push({ id, start: size.next, size: size.value });
    at = size.next + size.value;
  }
  return list;
}
const NAMES = { 0: 'custom', 1: 'type', 2: 'import', 3: 'function', 4: 'table', 5: 'memory', 6: 'global', 7: 'export', 8: 'start', 9: 'element', 10: 'code', 11: 'data', 12: 'datacount' };

section('busytex.wasm structure');
if (wasm.readUInt32LE(0) !== 0x6d736100) fail('no wasm magic number');
const secs = sections(wasm);
const byId = (list, id) => list.filter((s) => s.id === id).reduce((a, s) => a + s.size, 0);
const stockSecs = stockWasm ? sections(stockWasm) : null;
for (const id of [2, 5, 7, 10, 11]) {
  const now = byId(secs, id);
  const was = stockSecs ? byId(stockSecs, id) : null;
  info(`${NAMES[id].padEnd(8)} section ${now.toLocaleString('en').padStart(12)} B${was !== null ? `   stock ${was.toLocaleString('en').padStart(12)} B  (${pct(now, was)})` : ''}`);
}
info('stock figures recorded in README.md: code 7,573,470 B, data 24,894,339 B, file 32,507,525 B');
const customNames = secs.filter((s) => s.id === 0).map((s) => {
  const n = leb(wasm, s.start);
  return wasm.subarray(n.next, n.next + n.value).toString('utf8');
});
info(`custom sections: ${customNames.join(', ') || 'none'} (a "name" section would make function names searchable)`);

// Memory: as engine-patch.ts requires (one memory defined in the module, flags 1, maximum 576 MiB).
const mem = secs.find((s) => s.id === 5);
if (!mem) fail('no memory section (memory imported?): engine-patch.ts would refuse this engine');
else {
  const count = leb(wasm, mem.start);
  const flags = wasm[count.next];
  const min = leb(wasm, count.next + 1);
  const max = flags & 1 ? leb(wasm, min.next) : null;
  const desc = `count ${count.value}, flags ${flags}, initial ${min.value * 65536} B, maximum ${max ? max.value * 65536 : 'none'} B`;
  if (count.value === 1 && flags === 1 && max && max.value * 65536 === 603979776) ok(`memory as engine-patch.ts expects: ${desc}`);
  else fail(`memory not as engine-patch.ts expects (1 memory, flags 1, maximum 603979776): ${desc}`);
}

// ---------------------------------------------------------------- compile, exports, imports
section('WebAssembly.Module: validation, exports, imports');
let mod = null;
if (flag('--no-compile')) info('skipped (--no-compile)');
else {
  try {
    mod = await WebAssembly.compile(wasm);
    ok('WebAssembly.compile accepted the module');
  } catch (e) {
    fail(`WebAssembly.compile rejected the module: ${e.message}`);
  }
}
if (mod) {
  const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
  info(`${exports.length} exports: ${exports.slice(0, 20).join(', ')}${exports.length > 20 ? ', ...' : ''}`);
  for (const name of ['main', 'flush_streams']) {
    if (exports.includes(name) || exports.includes(`_${name}`)) ok(`exports ${name} (EXPORTED_FUNCTIONS of the Makefile)`);
    else warn(`no export named ${name}: check -sEXPORTED_FUNCTIONS in the link line`);
  }
  const imports = WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}`);
  info(`${imports.length} imports`);
  if (stockWasm) {
    const stockImports = new Set(WebAssembly.Module.imports(await WebAssembly.compile(stockWasm)).map((i) => `${i.module}.${i.name}`));
    const added = imports.filter((i) => !stockImports.has(i));
    const removed = [...stockImports].filter((i) => !imports.includes(i));
    info(`imports gone since the stock engine (${removed.length}): ${removed.join(', ') || 'none'}`);
    // The link ignores unresolved symbols (-Wl,--unresolved-symbols=ignore-all): a function that only a
    // LuaTeX object defined, and that pdfTeX/XeTeX code still calls, becomes a NEW import that aborts
    // with "missing function: <name>" when called.
    if (added.length) warn(`NEW imports (symbols now unresolved; each traps if called) (${added.length}): ${added.join(', ')}`);
    else ok('no import that the stock engine did not have (no symbol became unresolved)');
  }
}

// ---------------------------------------------------------------- strings
section('strings in busytex.wasm (data segments)');
const count = (buf, s) => {
  const needle = Buffer.from(s, 'latin1');
  let n = 0;
  let at = buf.indexOf(needle);
  while (at >= 0) { n++; at = buf.indexOf(needle, at + 1); }
  return n;
};
// [string, expectation, how sure, where it comes from]
const STRINGS = [
  ['This is pdfTeX, Version 3.141592653-', 'present', 'high', 'pdfTeX BANNER, texk/web2c/pdftexdir/pdftexextra.h:28'],
  ['This is XeTeX, Version 3.141592653-', 'present', 'high', 'XeTeX BANNER, texk/web2c/xetexdir/xetexextra.h:59'],
  ['busytex-fontindex.txt', 'present', 'high', 'font_index.cpp (upstream check_font_assets.sh tests this)'],
  ['kpathsea version', 'present', 'high', 'kpathsea'],
  ['\npdftex\nxetex\nxdvipdfmx\nbibtex8\nmakeindex\nkpsewhich\nkpsestat\nkpseaccess\nkpsereadlink', 'present', 'high', 'applet list of busytex.c built without BUSYTEX_LUATEX (busytex.c:100-126)'],
  ['\npdftex\nluatex\nluahbtex\nxetex', 'absent', 'high', 'applet list of busytex.c with BUSYTEX_LUATEX (stock)'],
  ['luahblatex', 'absent', 'high', 'busytex.c applet name (busytex.c:140), only place in the stock binary'],
  ['This is LuaHBTeX, Version', 'absent', 'high', 'LuaTeX banner, texk/web2c/luatexdir/lua/luainit.c:968'],
  ['engine=luahbtex', 'absent', 'high', 'texk/web2c/luatexdir/lua/luainit.c:963'],
  ['luaopen_', 'absent', 'high', 'Lua 5.3 LUA_POF, libs/lua53/lua53-src/src/loadlib.c:52'],
  ['Copyright (C) 1994-2020 Lua.org', 'absent', 'high', 'Lua 5.3 LUA_COPYRIGHT, libs/lua53/lua53-src/src/lua.h:25'],
  ['This is MetaPost, Version ', 'absent', 'high', 'MPlib default_banner, texk/web2c/mplibdir/mp.w:74'],
  ['zip-file central directory not found', 'absent', 'medium', 'zziplib error table, libs/zziplib/zziplib-src/zzip/err.c:30 (kept only if zzip_strerror is linked)'],
  ['luaharfbuzz', 'absent', 'medium', 'luaharfbuzz module name (2 in stock)'],
  ['LuaSocket', 'absent', 'medium', 'luasocket version string (1 in stock)'],
  ['directlua', 'absent', 'medium', 'LuaTeX primitive name, texk/web2c/luatexdir/tex/commands.c:343'],
  ['FontForge', 'absent', 'medium', 'libff (luafontloader) strings, 27 in stock'],
  ['invalid compressed object number ', 'present', 'medium', 'pplib, libs/pplib/pplib-src/src/ppload.c:2134: EXPECTED PRESENT, XeTeX links pplib for PDF images (xetexdir/pdfimage.cpp)'],
];
for (const [s, want, sure, where] of STRINGS) {
  const n = count(wasm, s);
  const was = stockWasm ? count(stockWasm, s) : null;
  const shown = JSON.stringify(s).slice(0, 60);
  const line = `${shown}: ${n}${was !== null ? ` (stock ${was})` : ''}  [${sure}; ${where}]`;
  const good = want === 'present' ? n > 0 : n === 0;
  if (good) ok(line);
  else if (sure === 'high') fail(`${line}  expected ${want}`);
  else warn(`${line}  expected ${want}`);
}
for (const s of ['Lua 5.3', 'mplib', 'luatex', 'pplib', 'HarfBuzz', 'graphite', 'FreeType', 'ICU', 'libpng']) {
  info(`for information, ${JSON.stringify(s)}: ${count(wasm, s)}${stockWasm ? ` (stock ${count(stockWasm, s)})` : ''}`);
}

// ---------------------------------------------------------------- JavaScript
section('busytex.js and busytex_pipeline.js');
for (const [what, anchor] of [
  ['KPSE_REMOTE.pathFor (engine-patch.ts patch 1)', "return KPSE_REMOTE.dir + '/' + format + '_' + safe;"],
  ['getHeapMax (engine-patch.ts patch 2)', '      603979776;\n  var _emscripten_get_heap_max = () => getHeapMax();'],
]) {
  const n = js.split(anchor).length - 1;
  if (n === 1) ok(`busytex.js holds ${what} once`);
  else fail(`busytex.js holds ${what} ${n} times: libs/compiler-busytex/src/engine-patch.ts will refuse this engine`);
}
for (const s of ['luahbtex_bibtex8', 'luatex_bibtex8', 'luahblatex.fmt', "'luahblatex'"]) {
  if (pipelineJs.includes(s)) fail(`busytex_pipeline.js still names ${s} (patch 0003 not applied?)`);
  else ok(`busytex_pipeline.js does not name ${s}`);
}
if (/supported_drivers = \['xetex_bibtex8_dvipdfmx', 'pdftex_bibtex8'\]/.test(pipelineJs)) ok('busytex_pipeline.js supports xetex_bibtex8_dvipdfmx and pdftex_bibtex8 only');
else warn('busytex_pipeline.js supported_drivers is not the patched line');

// ---------------------------------------------------------------- data package
section('texlive-basic.js (the data package the core bundle is made from)');
for (const f of ['/texmf-var/web2c/pdftex/pdflatex.fmt', '/texmf-var/web2c/xetex/xelatex.fmt', '/texlive/icudt78l.dat']) {
  if (basicJs.includes(`${f}"`)) ok(`packs ${f}`);
  else fail(`does not pack ${f}`);
}
if (basicJs.includes('/texmf-var/web2c/luahbtex/')) fail('packs files under texmf-var/web2c/luahbtex/ (a LuaTeX format or log)');
else ok('packs nothing under texmf-var/web2c/luahbtex/ (no luahblatex.fmt)');
for (const f of ['/luatex-cache/generic/names/luaotfload-names.lua.gz', '/tex/generic/config/language.dat.lua']) {
  if (basicJs.includes(`${f}"`)) info(`still packs ${f} (LuaTeX-only data; harmless; the core should stop taking it)`);
}

// ---------------------------------------------------------------- sizes
section('sizes');
const brotli = (buf) => brotliCompressSync(buf, {
  params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length },
}).length;
const doBr = !flag('--no-brotli');
// Today's figures: README.md (raw bytes of the release files), SIZES.md (engine/ total and formats).
const TODAY = {
  'busytex.wasm': 32507525,
  'busytex.js': 271047,
  'busytex_pipeline.js': 36266,
  'texlive-basic.data': 92785062,
};
let engineRaw = 0;
let engineBr = 0;
for (const f of ENGINE) {
  const buf = readFileSync(join(out, f));
  engineRaw += buf.length;
  const br = doBr ? brotli(buf) : null;
  if (br !== null) engineBr += br;
  const was = TODAY[f];
  info(`${f.padEnd(22)} raw ${buf.length.toLocaleString('en').padStart(12)} B${was ? `  today ${was.toLocaleString('en').padStart(12)} (${pct(buf.length, was)})` : ''}${br !== null ? `   brotli ${br.toLocaleString('en').padStart(11)} B` : ''}`);
}
info(`engine/ (5 files)      raw ${engineRaw.toLocaleString('en').padStart(12)} B  today   32,821,649 (${pct(engineRaw, 32821649)})${doBr ? `   brotli ${engineBr.toLocaleString('en').padStart(11)} B  today 8,429,337 (${pct(engineBr, 8429337)})` : ''}`);
{
  const buf = readFileSync(join(out, 'texlive-basic.data'));
  info(`texlive-basic.data     raw ${buf.length.toLocaleString('en').padStart(12)} B  today   92,785,062 (${pct(buf.length, 92785062)})  (not served; the core is cut from it)`);
}
for (const [f, todayRaw, todayBrQ9] of [['pdflatex.fmt', 3.37e6, 3.32e6], ['xelatex.fmt', 5.95e6, 3.82e6]]) {
  const p = join(out, 'formats', f);
  if (!existsSync(p)) { warn(`formats/${f} not in the output folder (build.sh step 12 copies it)`); continue; }
  const buf = readFileSync(p);
  info(`formats/${f.padEnd(14)} raw ${buf.length.toLocaleString('en').padStart(12)} B  today ~${mb(todayRaw)}${doBr ? `   brotli ${brotli(buf).toLocaleString('en').padStart(11)} B (SIZES.md gives ${mb(todayBrQ9)} at q9)` : ''}`);
}
if (existsSync(join(out, 'formats', 'luahblatex.fmt'))) fail('formats/luahblatex.fmt exists');
info('the core bundle also loses luahblatex.fmt (5.65 MB raw, 3.11 MB Brotli in SIZES.md) once build-core.mjs stops taking it');

console.log(`\n${failures ? `${failures} FAILURE(S)` : 'all hard checks passed'}, ${warnings} warning(s)`);
process.exit(failures ? 1 : 0);
