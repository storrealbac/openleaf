// Returning visitor: same browser context (IndexedDB kept), second page load.
// Measures what Emscripten's EM_PRELOAD_CACHE saves. Writes results/revisit.json.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'http://localhost:5181';
const browser = await chromium.launch();
const ctx = await browser.newContext();
const out = {};
for (const visit of ['first', 'second', 'third']) {
  await fetch(`${BASE}/__stats/reset?label=revisit:${visit}`);
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForFunction(() => window.bench);
  const r = await page.evaluate(() => window.bench.compile({ project: 'article', engine: 'pdflatex', mode: 'full' }));
  const stats = await (await fetch(`${BASE}/__stats`)).json();
  out[visit] = { ok: r.ok, initMs: Math.round(r.initMs), compileMs: Math.round(r.ms), firstPdfSinceNavigationMs: Math.round(r.finishedAt), bytes: stats.bytes, dataBytes: stats.byPath['/busytex/texlive-recommended.data']?.bytes || 0, wasmBytes: stats.byPath['/busytex/busytex.wasm']?.bytes || 0 };
  console.log(visit, JSON.stringify(out[visit]));
  await page.close();
}
await browser.close();
fs.writeFileSync(path.join(ROOT, 'results', 'revisit.json'), JSON.stringify(out, null, 2));
