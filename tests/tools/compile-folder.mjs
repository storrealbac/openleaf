#!/usr/bin/env node
// node tests/tools/compile-folder.mjs <corpus-folder> <out-dir> [--browser firefox]
//
// Diagnoses one corpus document by hand: imports the folder as a zip into the
// built app (served at E2E_BASE_URL, default http://127.0.0.1:5201; start it with
// `node apps/web/scripts/serve-build.mjs --port 5201`), compiles with the engine
// and main file from expect.json, and writes the PDF, the raw log and a
// screenshot to <out-dir>. Exits 0 whatever the outcome; prints the outcome.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { chromium, firefox } from 'playwright';
import { writeZip } from '../e2e/zip.ts';

const [folderArg, outArg, flag, browserName] = process.argv.slice(2);
if (!folderArg || !outArg) {
  console.error('usage: compile-folder.mjs <corpus-folder> <out-dir> [--browser firefox]');
  process.exit(2);
}
const folder = resolve(folderArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const name = basename(folder);
const expected = JSON.parse(readFileSync(join(folder, 'expect.json'), 'utf8'));
const LABEL = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };

function filesOf(dir, root = dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return filesOf(path, root);
    if (dir === root && (entry === 'expect.json' || entry === 'LICENSE.md')) return [];
    return [{ path: relative(root, path), bytes: readFileSync(path) }];
  });
}

const browserType = flag === '--browser' && browserName === 'firefox' ? firefox : chromium;
const browser = await browserType.launch();
const page = await browser.newPage({ acceptDownloads: true, baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5201' });
const status = page.locator('[data-slot="compile-status"]');
try {
  await page.goto('/projects');
  await page.getByTestId('import-zip-input').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip', buffer: writeZip(filesOf(folder)) });
  await page.waitForURL(/\/p\//);
  const engine = page.getByRole('combobox', { name: 'Engine' });
  if ((await engine.textContent())?.trim() !== LABEL[expected.engine]) {
    await engine.click();
    await page.getByRole('option', { name: LABEL[expected.engine] }).click();
  }
  const main = page.getByRole('combobox', { name: 'Main file' });
  if ((await main.textContent())?.trim() !== expected.mainFile) {
    await main.click();
    await page.getByRole('option', { name: expected.mainFile, exact: true }).click();
  }
  await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') === 'done', null, { timeout: 300_000 });
  const started = Date.now();
  // NO_RECOMPILE=1 keeps the result of the compiles the import and the settings started.
  if (process.env.NO_RECOMPILE !== '1') {
    await page.getByRole('button', { name: 'Recompile' }).click();
    await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') !== 'done', null, { polling: 'raf', timeout: 10_000 });
    await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') === 'done', null, { timeout: 300_000 });
  }
  const outcome = await status.getAttribute('data-outcome');
  console.log(`${name}: outcome ${outcome} after ${((Date.now() - started) / 1000).toFixed(1)} s`);

  const panel = page.locator('[data-slot="compile-log"]');
  const toggle = panel.getByRole('button', { name: /^Log/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await panel.getByRole('tab', { name: 'Raw log' }).click();
  const pre = panel.locator('pre[aria-label="Raw log"]');
  writeFileSync(join(out, `${name}.log`), (await pre.count()) > 0 ? ((await pre.textContent()) ?? '') : '');
  await page.screenshot({ path: join(out, `${name}.png`) });
  const pdfButton = page.getByRole('button', { name: 'Download PDF' });
  if (await pdfButton.isEnabled()) {
    const [download] = await Promise.all([page.waitForEvent('download'), pdfButton.click()]);
    await download.saveAs(join(out, `${name}.pdf`));
  }
} finally {
  await browser.close();
}
