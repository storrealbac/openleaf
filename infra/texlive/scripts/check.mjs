// Check that the engine compiles from these assets, loaded cross-origin, and
// measure what a first visit transfers.
//
// Starts serve.mjs (port 5190, or a free port when 5190 is taken) and a page
// server on another origin. For each case, in a fresh headless Chromium context
// (empty HTTP cache, new worker, empty engine caches), one engine pass compiles
// the document and the asset server's log gives every byte the visit pulled.
//
// Cases: hello world on pdfLaTeX, XeLaTeX and LuaLaTeX; a font loaded by family
// name on XeLaTeX; the same on LuaLaTeX.
//
// Usage: node scripts/check.mjs [--only <case>] [--port <n>] [--delay <ms>] [--no-brotli] [--json <file>]
// Exit code 0 when every case passes.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PKG, SITE, VENDOR, arg, mb, sizesOf } from './lib.mjs';

const hello = (engine) => `\\documentclass{article}
\\begin{document}
Hello from ${engine}. CHECK-${engine.toUpperCase()}-OK
\\end{document}
`;
const byName = (engine) => `\\documentclass{article}
\\usepackage{fontspec}
\\setmainfont{Libertinus Serif}
\\begin{document}
Font by family name on ${engine}. CHECK-${engine.toUpperCase()}-FONTNAME-OK
\\end{document}
`;

const CASES = [
  { name: 'pdflatex-hello', engine: 'pdflatex', tex: hello('pdflatex'), expect: 'CHECK-PDFLATEX-OK' },
  { name: 'xelatex-hello', engine: 'xelatex', tex: hello('xelatex'), expect: 'CHECK-XELATEX-OK' },
  { name: 'lualatex-hello', engine: 'lualatex', tex: hello('lualatex'), expect: 'CHECK-LUALATEX-OK' },
  { name: 'xelatex-font-by-name', engine: 'xelatex', tex: byName('xelatex'), expect: 'CHECK-XELATEX-FONTNAME-OK', font: 'LibertinusSerif-Regular' },
  { name: 'lualatex-font-by-name', engine: 'lualatex', tex: byName('lualatex'), expect: 'CHECK-LUALATEX-FONTNAME-OK', font: 'LibertinusSerif-Regular' },
].filter((c) => !arg('--only') || c.name === arg('--only'));

if (!existsSync(join(SITE, 'manifest.json'))) {
  console.error('vendor/site/manifest.json missing: run pnpm --filter @infra/texlive prepare-assets');
  process.exit(1);
}

const reports = join(VENDOR, 'reports');
mkdirSync(reports, { recursive: true });
const serverLog = join(reports, 'check-requests.jsonl');
rmSync(serverLog, { force: true });

/** Start serve.mjs; resolve to its port. */
function startAssets(port) {
  const args = [join(PKG, 'scripts', 'serve.mjs'), '--port', String(port), '--log', serverLog, '--delay', arg('--delay', '0')];
  if (process.argv.includes('--no-brotli')) args.push('--no-brotli');
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => {
      const m = String(d).match(/http:\/\/localhost:(\d+)\//);
      if (m) resolve({ child, port: Number(m[1]) });
    });
    child.on('exit', (code) => reject(new Error(`serve exited ${code}: ${err.trim()}`)));
  });
}

let assets;
try {
  assets = await startAssets(Number(arg('--port', 5190)));
} catch (e) {
  if (arg('--port')) throw e;
  console.log(`${e.message}; using a free port instead`);
  assets = await startAssets(0);
}
const ASSETS = `http://localhost:${assets.port}/`;

// The page lives on its own origin (other host name and port), as the app will.
const PAGES = { '/': 'page.html', '/worker.js': 'worker.js' };
const pageServer = createServer((req, res) => {
  const f = PAGES[new URL(req.url, 'http://x').pathname];
  if (!f) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : 'text/javascript', 'cache-control': 'no-store' });
  res.end(readFileSync(join(PKG, 'check', f)));
});
await new Promise((r) => pageServer.listen(0, '127.0.0.1', r));
const PAGE = `http://127.0.0.1:${pageServer.address().port}/`;
console.log(`assets ${ASSETS}  page ${PAGE}`);

const hasPoppler = (() => {
  try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

function requestsBetween(t0, t1) {
  if (!existsSync(serverLog)) return [];
  return readFileSync(serverLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.at >= t0 && r.at <= t1);
}

function bytesOf(reqs) {
  let raw = 0;
  let sent = 0;
  let br = 0;
  for (const r of reqs) {
    if (r.status !== 200) continue;
    raw += r.raw;
    sent += r.sent;
    br += sizesOf(join(SITE, r.path)).br;
  }
  return { raw, sent, br };
}

const group = (p) => (p.startsWith('/texmf/') ? 'tree' : p.split('/')[1] || p);

const browser = await chromium.launch();
const results = [];
for (const c of CASES) {
  process.stdout.write(`== ${c.name} ... `);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  const t0 = Date.now(); // the page itself comes from the page server, not the asset server
  await page.goto(PAGE);
  await page.waitForFunction(() => window.check);
  let r;
  let failure = null;
  try {
    r = await page.evaluate((a) => window.check.compile(a), {
      manifestUrl: `${ASSETS}manifest.json`, engine: c.engine, mainFile: 'main.tex', files: [{ path: 'main.tex', text: c.tex }],
    });
  } catch (e) {
    failure = String(e).slice(0, 2000);
  }
  const t1 = Date.now() + 50;
  await ctx.close();
  await new Promise((res) => setTimeout(res, 100)); // let the server log flush
  const reqs = requestsBetween(t0, t1);
  const byGroup = {};
  for (const q of reqs) {
    const g = group(q.path);
    byGroup[g] ||= { requests: 0, raw: 0, sent: 0, br: 0 };
    const b = bytesOf([q]);
    byGroup[g].requests++;
    byGroup[g].raw += b.raw;
    byGroup[g].sent += b.sent;
    byGroup[g].br += b.br;
  }
  const out = { name: c.name, engine: c.engine, ok: false, checks: {}, total: { requests: reqs.length, ...bytesOf(reqs) }, byGroup, errors };
  if (failure) out.failure = failure;
  if (r) {
    const fetches = r.lookups.filter((l) => l.kind === 'fetch');
    out.exitCode = r.exitCode;
    out.ms = r.ms;
    out.treeFetches = fetches.length;
    out.treeFetchErrors = r.lookups.filter((l) => l.kind === 'error' || (l.kind === 'fetch' && l.status !== 200)).length;
    out.indexMisses = r.lookups.filter((l) => l.kind === 'index-miss').length;
    out.fetched = fetches.map((l) => `${l.format}:${l.path}`);
    const pdf = r.pdf ? Buffer.from(r.pdf, 'base64') : null;
    out.checks.exitCode0 = r.exitCode === 0;
    out.checks.pdf = !!pdf && pdf.subarray(0, 5).toString() === '%PDF-';
    if (pdf) {
      const pdfPath = join(reports, `${c.name}.pdf`);
      writeFileSync(pdfPath, pdf);
      if (hasPoppler) {
        out.checks.text = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' }).includes(c.expect);
        const fonts = execFileSync('pdffonts', [pdfPath], { encoding: 'utf8' }).trim().split('\n').slice(2).map((l) => l.split(/\s+/)[0]);
        out.pdfFonts = fonts;
        // Subset tag "ABCDEF+" in front; xdvipdfmx adds "-Identity-H" to CID-keyed fonts.
        if (c.font) out.checks.font = fonts.some((f) => f.replace(/^[A-Z]{6}\+/, '').replace(/-Identity-[HV]$/, '') === c.font);
      } else if (c.font) {
        out.checks.font = pdf.includes(Buffer.from(c.font));
      }
    }
    if (!out.checks.exitCode0 || !out.checks.pdf) out.logTail = r.log.slice(-6000);
  }
  out.ok = !failure && Object.values(out.checks).length > 0 && Object.values(out.checks).every(Boolean);
  results.push(out);
  console.log(out.ok ? 'ok' : 'FAILED');
  console.log(`   exit ${out.exitCode}, checks ${JSON.stringify(out.checks)}, tree fetches ${out.treeFetches}, index misses ${out.indexMisses}, ms ${JSON.stringify(out.ms)}`);
  console.log(`   first visit: ${out.total.requests} requests, raw ${mb(out.total.raw)}, Brotli ${mb(out.total.br)}, on the wire ${mb(out.total.sent)}`);
  for (const [g, v] of Object.entries(byGroup)) console.log(`     ${g.padEnd(9)} ${String(v.requests).padStart(4)} req  raw ${mb(v.raw).padStart(10)}  br ${mb(v.br).padStart(10)}`);
  if (failure) console.log(`   ${failure}`);
  if (out.logTail) console.log(out.logTail.split('\n').slice(-40).join('\n'));
}
await browser.close();
assets.child.kill();
pageServer.close();

const manifest = JSON.parse(readFileSync(join(SITE, 'manifest.json'), 'utf8'));
const report = { at: new Date().toISOString(), version: manifest.version, delayMs: Number(arg('--delay', '0')), results };
writeFileSync(arg('--json', join(reports, 'check.json')), JSON.stringify(report, null, 2));

console.log('\n| case | ok | requests | tree fetches | raw | Brotli |');
console.log('|---|---|---:|---:|---:|---:|');
for (const o of results) console.log(`| ${o.name} | ${o.ok ? 'yes' : 'NO'} | ${o.total.requests} | ${o.treeFetches ?? '-'} | ${o.total.raw.toLocaleString('en-US')} | ${o.total.br.toLocaleString('en-US')} |`);
const failed = results.filter((o) => !o.ok);
console.log(failed.length ? `\nFAILED: ${failed.map((o) => o.name).join(', ')}` : '\nall cases passed');
process.exit(failed.length ? 1 : 0);
