#!/usr/bin/env node
// node tests/tools/template-previews.mjs [<template id> ...] [--out <dir>]
//
// Writes the first page of each gallery template as a PNG 480 px wide, to
// apps/web/templates/<id>/preview.png (or <dir>/<id>.png with --out). Run it
// against the built app, as the corpus does: build it (cd apps/web &&
// bun run build, with VITE_ASSETS_BASE_URL and VITE_RELAY_URLS set; an empty relay
// list is fine), serve it on port 5201 (node apps/web/scripts/serve-build.mjs --port 5201;
// E2E_BASE_URL to use another address), then run this. With no id it does every
// template.
//
// For each template: imports the zip the app ships (the same bytes as
// /templates/<id>.zip) through the projects page, sets the engine and the main
// file of its template.json, compiles, and waits for the PDF viewer to draw page
// 1. The image is that canvas, scaled in the page to 480 px wide. If the viewer's
// canvas cannot be read, it falls back to rendering the downloaded PDF with
// pdftoppm (poppler, which the corpus already needs for pdftotext and pdfinfo).
// It also says when the page count differs from the record's `pages`.
//
// One failing template does not stop the others. At the end it lists the
// templates that failed and exits 1 if there were any.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { readTemplates, TEMPLATES_DIR, zipFiles } from '../../apps/web/scripts/templates.ts';

const WIDTH = 480;
const COMPILE_TIMEOUT = 300_000;
const LABEL = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };

const args = process.argv.slice(2);
const outFlag = args.indexOf('--out');
const outDir = outFlag >= 0 ? resolve(args[outFlag + 1] ?? '.') : null;
const ids = args.filter((a, i) => !a.startsWith('--') && (outFlag < 0 || i !== outFlag + 1));
const all = readTemplates();
const unknown = ids.filter((id) => !all.some((t) => t.record.id === id));
if (unknown.length > 0) {
  console.error(`unknown template: ${unknown.join(', ')}; known: ${all.map((t) => t.record.id).join(', ')}`);
  process.exit(2);
}
const chosen = ids.length > 0 ? all.filter((t) => ids.includes(t.record.id)) : all;
if (outDir) mkdirSync(outDir, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), 'template-previews-'));

function pdfPageCount(path) {
  const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
  return Number(/Pages:\s+(\d+)/.exec(info)?.[1] ?? 0);
}

/** Page 1 of the PDF as a PNG WIDTH px wide, with pdftoppm. */
function renderWithPoppler(pdfPath, id) {
  const prefix = join(scratch, `${id}-poppler`);
  execFileSync('pdftoppm', ['-png', '-f', '1', '-l', '1', '-singlefile', '-scale-to-x', String(WIDTH), '-scale-to-y', '-1', pdfPath, prefix]);
  return readFileSync(`${prefix}.png`);
}

/** Page 1 as the viewer drew it, scaled to WIDTH px wide in the page. */
async function renderFromViewer(page) {
  const first = page.locator('[data-slot="pdf-page"][data-page="1"][data-rendered] canvas');
  await first.waitFor({ state: 'attached', timeout: 60_000 });
  const dataUrl = await first.evaluate((canvas, width) => {
    if (!(canvas instanceof HTMLCanvasElement) || canvas.width === 0) throw new Error('page 1 has no drawn canvas');
    const out = document.createElement('canvas');
    out.width = width;
    out.height = Math.round((canvas.height * width) / canvas.width);
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }, WIDTH);
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
}

async function preview(browser, { record, files }) {
  // A wide window at twice the pixel density, so the viewer's canvas is wider than WIDTH.
  const context = await browser.newContext({ acceptDownloads: true, baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5201', viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const status = page.locator('[data-slot="compile-status"]');
  try {
    await page.goto('/projects');
    await page.getByTestId('import-zip-input').setInputFiles({ name: `${record.id}.zip`, mimeType: 'application/zip', buffer: Buffer.from(zipFiles(files)) });
    await page.waitForURL(/\/p\//);
    const engine = page.getByRole('combobox', { name: 'Engine' });
    if ((await engine.textContent())?.trim() !== LABEL[record.engine]) {
      await engine.click();
      await page.getByRole('option', { name: LABEL[record.engine] }).click();
    }
    const main = page.getByRole('combobox', { name: 'Main file' });
    if ((await main.textContent())?.trim() !== record.mainFile) {
      await main.click();
      await page.getByRole('option', { name: record.mainFile, exact: true }).click({ timeout: 10_000 });
    }
    // As the corpus does: let the compiles started by the import finish, then compile once more.
    await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') === 'done', null, { timeout: COMPILE_TIMEOUT });
    await page.getByRole('button', { name: 'Recompile' }).click();
    await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') !== 'done', null, { polling: 'raf', timeout: 10_000 });
    await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') === 'done', null, { timeout: COMPILE_TIMEOUT });
    const outcome = await status.getAttribute('data-outcome');
    if (outcome !== 'ok') throw new Error(`the compile ended with outcome "${outcome}"`);

    const pdfPath = join(scratch, `${record.id}.pdf`);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download PDF' }).click()]);
    await download.saveAs(pdfPath);
    const pages = pdfPageCount(pdfPath);
    const note = pages === record.pages ? '' : `; the PDF has ${pages} pages, template.json says ${record.pages}`;

    let png;
    let how = 'viewer';
    try {
      png = await renderFromViewer(page);
    } catch (error) {
      how = `pdftoppm (viewer: ${error instanceof Error ? error.message.split('\n')[0] : error})`;
      png = renderWithPoppler(pdfPath, record.id);
    }
    const target = outDir ? join(outDir, `${record.id}.png`) : join(TEMPLATES_DIR, record.id, 'preview.png');
    writeFileSync(`${target}.part`, png);
    renameSync(`${target}.part`, target);
    return { ok: true, message: `${target} (${png.length} bytes, from ${how})${note}`, pagesDiffer: note !== '' };
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch();
const failed = [];
const pageMismatch = [];
try {
  for (const template of chosen) {
    const id = template.record.id;
    const started = Date.now();
    try {
      const result = await preview(browser, template);
      if (result.pagesDiffer) pageMismatch.push(id);
      console.log(`ok   ${id}: ${result.message} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    } catch (error) {
      failed.push(id);
      console.log(`FAIL ${id}: ${error instanceof Error ? error.message.split('\n')[0] : error}`);
    }
  }
} finally {
  await browser.close();
}
console.log(`\n${chosen.length - failed.length} of ${chosen.length} previews written.`);
if (pageMismatch.length > 0) console.log(`Page count differs from template.json: ${pageMismatch.join(', ')}`);
if (failed.length > 0) {
  console.log(`Failed: ${failed.join(', ')}`);
  process.exit(1);
}
