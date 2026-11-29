// Playwright runner for the engine bench. Writes results/bench.json (or --out).
//
//   node bench.mjs                      all main cases + edge runs
//   node bench.mjs --only article/pdflatex,cjk/xelatex --repeats 5
//   node bench.mjs --skip-edge | --edge-only | --no-main
//
// Per case: fresh browser context -> cold compile (wrapper defaults), then 5 warm repeats
// (no edit, wrapper defaults), 5 one-character-edit recompiles (wrapper defaults), and
// 5 one-character-edit recompiles in "incremental" mode (aux kept, one pass).
// Starts server.mjs itself if nothing listens on :5181.
import { chromium, firefox } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'http://localhost:5181';
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const REPEATS = Number(opt('--repeats', 5));
const OUT = path.resolve(ROOT, opt('--out', 'results/bench.json'));
const PDF_DIR = path.join(ROOT, 'results', 'pdf');
fs.mkdirSync(PDF_DIR, { recursive: true });

const MAIN_CASES = [
  ['article', 'pdflatex'], ['beamer', 'pdflatex'], ['thesis', 'pdflatex'], ['thesis', 'lualatex'], ['cjk', 'xelatex'],
];
const PROBES = [['_minimal', 'pdflatex'], ['_preamble', 'pdflatex']];
const EXPECT = { thesis: ['Zzyzx'], cjk: ['你好世界'], article: ['Recompilation'], beamer: ['Browser'] };

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const r0 = (x) => (x == null ? null : Math.round(x));

// ---------- server ----------
async function up() { try { return (await fetch(`${BASE}/__stats`)).ok; } catch { return false; } }
let serverProc = null;
if (!(await up())) {
  serverProc = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { stdio: 'inherit' });
  for (let i = 0; i < 50 && !(await up()); i++) await new Promise((r) => setTimeout(r, 100));
}
const resetStats = (label) => fetch(`${BASE}/__stats/reset?label=${encodeURIComponent(label)}`);
const getStats = async () => (await fetch(`${BASE}/__stats`)).json();

// ---------- memory: PSS of this process's browser descendants ----------
function descendants(pid) {
  const kids = new Map();
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid).push(Number(d));
    } catch {}
  }
  const out = []; const stack = [pid];
  while (stack.length) { const p = stack.pop(); for (const k of kids.get(p) || []) { out.push(k); stack.push(k); } }
  return out;
}
function pssBytes(pids) {
  let total = 0;
  for (const p of pids) {
    try { const m = /Pss:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${p}/smaps_rollup`, 'utf8')); if (m) total += Number(m[1]) * 1024; } catch {}
  }
  return total;
}
function startMemSampler() {
  const exclude = new Set(serverProc ? [serverProc.pid, ...descendants(serverProc.pid)] : []);
  const pids = () => descendants(process.pid).filter((p) => !exclude.has(p));
  const baseline = pssBytes(pids());
  let peak = baseline;
  const t = setInterval(() => { const v = pssBytes(pids()); if (v > peak) peak = v; }, 250);
  return { stop: () => { clearInterval(t); return { baselineMB: r0(baseline / 1e6), peakMB: r0(peak / 1e6), peakDeltaMB: r0((peak - baseline) / 1e6) }; } };
}

// ---------- CPU throttle ----------
// CDP Emulation.setCPUThrottlingRate does not reach dedicated workers in this Chromium
// ("Operation is only supported for pages, not workers"; see scripts/throttle-check.mjs),
// and the engine runs in a worker. So we throttle at the OS level instead: Chromium puts
// itself in a systemd user scope (app-org.chromium.Chromium-<pid>.scope); we cap that whole
// scope at 100/rate % of one CPU. The engine is single-threaded, so this is about rate-x
// slower for engine work.
function chromiumScope() {
  for (const p of descendants(process.pid)) {
    try {
      const m = /(app-org\.chromium\.Chromium-\d+\.scope)/.exec(fs.readFileSync(`/proc/${p}/cgroup`, 'utf8'));
      if (m) return m[1];
    } catch {}
  }
  return null;
}
function osThrottle(rate) {
  const scope = chromiumScope();
  if (!scope) throw new Error('could not find the Chromium systemd scope to throttle');
  const quota = `${Math.round(100 / rate)}%`;
  execFileSync('systemctl', ['--user', 'set-property', '--runtime', scope, `CPUQuota=${quota}`]);
  const cgroupDir = `/sys/fs/cgroup/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/app.slice/${scope}`;
  let cpuMax = null;
  try { cpuMax = fs.readFileSync(`${cgroupDir}/cpu.max`, 'utf8').trim(); } catch {}
  return { method: 'systemd CPUQuota on the Chromium scope', scope, quota, cpuMax };
}

// ---------- helpers ----------
async function openPage(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => window.bench);
  return { context, page };
}
const compile = (page, args) => page.evaluate((a) => window.bench.compile(a), args);
function slim(r) { const { pdfB64, log, ...rest } = r; return { ...rest, ms: r0(r.ms), finishedAt: r0(r.finishedAt), initMs: r0(r.initMs) }; }
function checkPdf(name, r, project) {
  if (!r.pdfB64) return { saved: null, textOk: false };
  const file = path.join(PDF_DIR, `${name}.pdf`);
  fs.writeFileSync(file, Buffer.from(r.pdfB64, 'base64'));
  let text = '', pages = null;
  try { text = execFileSync('pdftotext', ['-enc', 'UTF-8', file, '-'], { encoding: 'utf8' }); } catch {}
  try { pages = Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [file], { encoding: 'utf8' }))[1]); } catch {}
  const want = EXPECT[project] || [];
  const found = Object.fromEntries(want.map((w) => [w, text.includes(w)]));
  return { saved: path.relative(ROOT, file), pdfinfoPages: pages, expected: found, textOk: want.every((w) => found[w]) };
}

async function runCase(browser, browserName, project, engine, { repeats = REPEATS, rate = 1, tag = '' } = {}) {
  const name = `${project}-${engine}${tag}`;
  console.log(`\n== ${name} (${browserName}, cpu x${rate})`);
  const mem = browserName === 'chromium' ? startMemSampler() : null;
  await resetStats(`${name}:cold`);
  const { context, page } = await openPage(browser);
  const throttleReport = rate !== 1 ? osThrottle(rate) : null;
  const cold = await compile(page, { project, engine, mode: 'full' });
  const coldStats = await getStats();
  const check = checkPdf(name, cold, project);
  console.log(`  cold: ok=${cold.ok} pages=${cold.pages} init=${r0(cold.initMs)}ms compile=${r0(cold.ms)}ms firstPdfAt=${r0(cold.finishedAt)}ms bytes=${coldStats.bytes} remote=${coldStats.remote.requests} text=${check.textOk}`);
  const series = async (label, args) => {
    const out = [];
    for (let i = 0; i < repeats; i++) {
      const r = await compile(page, args);
      out.push(slim(r));
      if (!r.ok) console.log(`  ${label} #${i} FAILED`);
    }
    const ms = out.map((x) => x.ms);
    console.log(`  ${label}: median ${r0(median(ms))}ms [${ms.join(', ')}]`);
    return { medianMs: r0(median(ms)), allMs: ms, runs: out };
  };
  const warm = await series('warm (full, no edit)', { project, engine, mode: 'full' });
  const editFull = await series('edit (full)', { project, engine, mode: 'full', edit: true });
  const editIncr = await series('edit (incremental, 1 pass)', { project, engine, mode: 'incremental', edit: true });
  // Check the last incremental PDF still has the content.
  const lastIncr = await compile(page, { project, engine, mode: 'incremental', edit: true });
  const checkIncr = checkPdf(`${name}-incremental`, lastIncr, project);
  const memory = mem ? mem.stop() : null;
  await context.close();
  return {
    name, project, engine, browser: browserName, cpuThrottle: rate, throttleReport,
    pages: cold.pages, ok: cold.ok, crossOriginIsolated: cold.crossOriginIsolated, userAgent: cold.userAgent,
    cold: { ...slim(cold), coldFirstPdfSinceNavigationMs: r0(cold.finishedAt), bytesTransferred: coldStats.bytes, requests: coldStats.requests, remote: coldStats.remote, byPath: coldStats.byPath },
    contentCheck: check, contentCheckIncremental: checkIncr,
    warm, editFull, editIncremental: editIncr,
    synctexBytes: cold.synctexBytes, memory,
  };
}

async function brokenThenGood(browser) {
  console.log('\n== edge: broken then article in the same warm worker');
  const { context, page } = await openPage(browser);
  await page.evaluate(() => window.bench.init());
  const t0 = Date.now();
  const bad = await compile(page, { project: 'broken', engine: 'pdflatex', mode: 'full' });
  const badWall = Date.now() - t0;
  const line12 = /l\.12 \\thisMacroIsUndefined/.test(bad.log || '');
  const undefinedCs = /Undefined control sequence/.test(bad.log || '');
  const good = await compile(page, { project: 'article', engine: 'pdflatex', mode: 'full' });
  const goodCheck = checkPdf('edge-after-broken-article', good, 'article');
  await context.close();
  const pass = !bad.ok && line12 && badWall <= 30000 && good.ok && goodCheck.textOk;
  const excerpt = (bad.log || '').split('\n').filter((l) => /Undefined control|^l\.\d+/.test(l)).slice(0, 4);
  console.log(`  broken: ok=${bad.ok} ms=${r0(bad.ms)} line12=${line12} | then article ok=${good.ok} ms=${r0(good.ms)} -> ${pass ? 'PASS' : 'FAIL'}`);
  return { pass, broken: { ok: bad.ok, exitCode: bad.exitCode, ms: r0(bad.ms), wallMs: badWall, mentionsLine12: line12, undefinedControlSequence: undefinedCs, logExcerpt: excerpt, error: bad.error || null }, after: { ok: good.ok, ms: r0(good.ms), pages: good.pages, check: goodCheck } };
}

async function probes(browser) {
  console.log('\n== probes: where the time goes');
  const { context, page } = await openPage(browser);
  const init = await page.evaluate(() => window.bench.init());
  const out = { initMs: r0(init.initMs) };
  for (const [project, engine] of [...PROBES, ['article', 'pdflatex']]) {
    // warm up once (fills remote cache in the worker), then 5 incremental one-pass compiles
    await compile(page, { project, engine, mode: 'full' });
    const ms = [];
    let bd = null;
    for (let i = 0; i < 5; i++) { const r = await compile(page, { project, engine, mode: 'incremental', edit: true }); ms.push(r0(r.ms)); bd = r.breakdown; }
    out[project] = { onePassMedianMs: r0(median(ms)), allMs: ms, lastBreakdown: bd };
    console.log(`  ${project}: one pass median ${r0(median(ms))}ms`);
  }
  for (const engine of ['lualatex', 'xelatex']) {
    await compile(page, { project: '_minimal', engine, mode: 'full' });
    const ms = [];
    for (let i = 0; i < 5; i++) ms.push(r0((await compile(page, { project: '_minimal', engine, mode: 'incremental', edit: true })).ms));
    out[`_minimal-${engine}`] = { onePassMedianMs: r0(median(ms)), allMs: ms };
    console.log(`  _minimal/${engine}: one pass median ${r0(median(ms))}ms`);
  }
  await context.close();
  return out;
}

// ---------- main ----------
const results = { startedAt: new Date().toISOString(), host: { node: process.version, playwright: '1.65.1', cpus: (await import('node:os')).cpus().length, cpuModel: (await import('node:os')).cpus()[0].model, loadavgAtStart: (await import('node:os')).loadavg() }, repeats: REPEATS, cases: [], throttled: [], edge: {} };
const prev = fs.existsSync(OUT) && flag('--merge') ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
const only = opt('--only', null)?.split(',');
const save = () => fs.writeFileSync(OUT, JSON.stringify(prev ? { ...prev, ...results, cases: results.cases.length ? results.cases : prev.cases, throttled: results.throttled.length ? results.throttled : prev.throttled, edge: { ...prev.edge, ...results.edge } } : results, null, 2));

const chrome = await chromium.launch();
results.host.chromium = chrome.version();
try {
  if (!flag('--edge-only') && !flag('--no-main')) {
    for (const [p, e] of MAIN_CASES) {
      if (only && !only.includes(`${p}/${e}`)) continue;
      results.cases.push(await runCase(chrome, 'chromium', p, e)); save();
    }
  }
  if (!flag('--skip-edge')) {
    if (!only || flag('--edge-only')) {
      results.edge.probes = await probes(chrome); save();
      results.edge.brokenThenGood = await brokenThenGood(chrome); save();
    }
  }
} finally {
  await chrome.close();
}
const edgeOn = !flag('--skip-edge') && (!only || flag('--edge-only'));
if (edgeOn && !flag('--no-throttle')) {
  // Throttled runs get their own browser (the only one open), so the CPU cap dies with it.
  const slow = await chromium.launch();
  try {
    for (const [p, e] of [['article', 'pdflatex'], ['thesis', 'pdflatex']]) {
      results.throttled.push(await runCase(slow, 'chromium', p, e, { rate: 4, tag: '-cpu4x', repeats: 3 })); save();
    }
  } finally { await slow.close(); }
}
if (edgeOn && !flag('--no-firefox')) {
  const ff = await firefox.launch();
  results.host.firefox = ff.version();
  try { results.edge.firefox = await runCase(ff, 'firefox', 'article', 'pdflatex', { repeats: 3, tag: '-firefox' }); }
  catch (e) { results.edge.firefox = { error: String(e) }; console.log('  firefox failed:', e); }
  finally { await ff.close(); }
  save();
}
results.finishedAt = new Date().toISOString();
results.host.loadavgAtEnd = (await import('node:os')).loadavg();
save();
console.log('\nwrote', path.relative(ROOT, OUT));
if (serverProc) serverProc.kill();
