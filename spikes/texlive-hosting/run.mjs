// Playwright runner. Starts the plain static server, then for each project:
//   1. cold compile in a fresh browser context (empty HTTP cache, new worker);
//   2. saves the list of tree files that compile fetched;
//   3. second cold compile in another fresh context, prefetching that list in
//      parallel before compiling.
// Writes results/fetches.json and the PDFs to vendor/out/.
//
// Usage: node run.mjs [--only packages|fonts|beamer] [--index gz|txt] [--out fetches.json] [--cross-origin] [--delay ms] [--firefox] [--texmf-base url]
import { chromium, firefox } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 5184;
const BASE = `http://127.0.0.1:${PORT}/`;
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const CASES = [
  { project: 'packages', engine: 'pdflatex', expect: 'SPIKE-PACKAGES-OK' },
  { project: 'fonts', engine: 'xelatex', expect: 'SPIKE-FONTS-OK' },
  // Extra, not in the plan: a typical Beamer deck, to see the fetch count of a heavier class.
  { project: 'beamer', engine: 'pdflatex', expect: 'SPIKE-BEAMER-OK' },
].filter(c => !arg('--only') || c.project === arg('--only'));
// --cross-origin serves the tree from a second origin (port 5185), as R2 on its own domain would.
const CROSS = process.argv.includes('--cross-origin');
// --texmf-base <url> points the worker at any tree, e.g. a real R2 custom domain.
const TEXMF_BASE = arg('--texmf-base') || (CROSS ? `http://localhost:${PORT + 1}/texmf/` : '/texmf/');
const INDEX_URL = arg('--index') === 'txt' ? '/index/texmf-index.txt' : '/index/texmf-index.txt.gz';

const reqLog = join(HERE, 'results', 'requests.local.jsonl');
if (existsSync(reqLog)) rmSync(reqLog);
// --delay <ms> adds that much to every tree response (simulated round trip).
const DELAY = arg('--delay') || '0';
const server = spawn(process.execPath, [join(HERE, 'scripts', 'static-server.mjs'), String(PORT), DELAY], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res) => server.stdout.once('data', res));
let server2 = null;
if (CROSS) {
  server2 = spawn(process.execPath, [join(HERE, 'scripts', 'static-server.mjs'), String(PORT + 1), DELAY], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res) => server2.stdout.once('data', res));
}

// --firefox runs the same cases in Firefox (smoke check of the XHR shim).
const BROWSER = process.argv.includes('--firefox') ? 'firefox' : 'chromium';
const browser = await (BROWSER === 'firefox' ? firefox : chromium).launch();
const outDir = join(HERE, 'vendor', 'out');
mkdirSync(outDir, { recursive: true });

function serverRequestsSince(t0, t1) {
  const lines = readFileSync(reqLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return lines.filter(l => l.at >= t0 && l.at <= t1);
}

function summarize(r) {
  const fetches = r.lookups.filter(l => l.kind === 'fetch');
  const misses = r.lookups.filter(l => l.kind === 'index-miss');
  const errors = r.lookups.filter(l => l.kind === 'error' || (l.kind === 'fetch' && l.status !== 200));
  // Overlap check: with sync XHR each fetch must end before the next starts.
  let overlaps = 0;
  const sorted = [...fetches].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].start < sorted[i - 1].end) overlaps++;
  const byFormat = {};
  for (const f of fetches) { byFormat[f.format] ||= { count: 0, bytes: 0 }; byFormat[f.format].count++; byFormat[f.format].bytes += f.bytes; }
  const fetchMs = fetches.map(f => f.end - f.start);
  return {
    ok: r.ok, exitCode: r.exitCode,
    treeFetchesDuringCompile: fetches.length,
    treeBytesDuringCompile: fetches.reduce((a, f) => a + f.bytes, 0),
    indexAnsweredMisses: misses.length,
    failedFetches: errors.length,
    fetchesOverlapping: overlaps,
    sequential: overlaps === 0,
    localFetchMs: { sum: +fetchMs.reduce((a, b) => a + b, 0).toFixed(1), max: +Math.max(0, ...fetchMs).toFixed(1) },
    byFormat,
    ms: r.ms,
    index: r.ready,
    prefetch: r.prefetched ? { count: r.prefetched.count, bytes: r.prefetched.bytes, ms: +r.prefetched.ms.toFixed(1), concurrency: r.prefetched.concurrency, maxInFlight: maxInFlight(r.prefetched.timings) } : null,
  };
}

function maxInFlight(timings) {
  const ev = [];
  for (const t of timings) { ev.push([t.start, 1]); ev.push([t.end, -1]); }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, max = 0;
  for (const [, d] of ev) { cur += d; max = Math.max(max, cur); }
  return max;
}

async function coldRun(c, prefetch) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  await page.goto(BASE);
  await page.waitForFunction(() => window.spike);
  const t0 = Date.now();
  const r = await page.evaluate((a) => window.spike.compile(a), { project: c.project, engine: c.engine, prefetch, indexUrl: INDEX_URL, texmfBase: TEXMF_BASE });
  const t1 = Date.now();
  const coi = await page.evaluate(() => self.crossOriginIsolated);
  await ctx.close();
  const reqs = serverRequestsSince(t0, t1);
  const treeReqs = reqs.filter(q => q.path.startsWith('/texmf/'));
  const s = summarize(r);
  s.crossOriginIsolated = coi;
  s.server = {
    requestsTotal: reqs.length,
    bytesTotal: reqs.reduce((a, q) => a + q.bytes, 0),
    treeRequests: treeReqs.length,
    treeBytes: treeReqs.reduce((a, q) => a + q.bytes, 0),
    tree404: treeReqs.filter(q => q.status !== 200).length,
    nonTree: reqs.filter(q => !q.path.startsWith('/texmf/')).map(q => `${q.path} ${q.bytes}`),
  };
  s.consoleErrors = consoleErrors.slice(0, 10);
  let text = '';
  if (r.pdf) {
    const pdfPath = join(outDir, `${c.project}${prefetch ? '-prefetch' : ''}.pdf`);
    writeFileSync(pdfPath, Buffer.from(r.pdf, 'base64'));
    text = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
    s.pdfBytes = Buffer.from(r.pdf, 'base64').length;
    try { s.pdfFonts = execFileSync('pdffonts', [pdfPath], { encoding: 'utf8' }).trim().split('\n').slice(2).map(l => l.split(/\s+/)[0]); } catch {}
  }
  s.expectedTextFound = text.includes(c.expect);
  if (!s.ok || !s.expectedTextFound) s.logTail = r.log.slice(-4000);
  return { summary: s, lookups: r.lookups };
}

const results = { at: new Date().toISOString(), indexUrl: INDEX_URL, texmfBase: TEXMF_BASE, simulatedDelayMs: Number(DELAY), browser: BROWSER, cases: [] };
for (const c of CASES) {
  console.log(`== ${c.project}/${c.engine}: cold`);
  const cold = await coldRun(c, null);
  console.log(JSON.stringify(cold.summary, null, 1).slice(0, 3000));
  const list = cold.lookups.filter(l => l.kind === 'fetch' && l.status === 200).map(({ name, format, path }) => ({ name, format, path }));
  if (!arg('--out')) writeFileSync(join(HERE, 'results', `prefetch-${c.project}.json`), JSON.stringify(list, null, 1));
  console.log(`== ${c.project}/${c.engine}: cold + prefetch of ${list.length} files`);
  const pre = await coldRun(c, list);
  console.log(JSON.stringify(pre.summary, null, 1).slice(0, 3000));
  results.cases.push({
    ...c, cold: cold.summary, coldWithPrefetch: pre.summary,
    coldLookups: cold.lookups.map(l => ({ kind: l.kind, name: l.name, format: l.format, path: l.path, bytes: l.bytes })),
  });
}
const OUT = arg('--out') || 'fetches.json';
writeFileSync(join(HERE, 'results', OUT), JSON.stringify(results, null, 2));
await browser.close();
server.kill();
if (server2) server2.kill();
console.log(`wrote results/${OUT}`);
