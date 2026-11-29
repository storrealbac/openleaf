// The template corpus: each folder here is imported as a zip through the projects
// page, compiled with the real engine, and its PDF checked against expect.json
// (at least `minPages` pages, every `mustContain` string in pdftotext's output).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import { COMPILE_TIMEOUT, downloadPdf, expectOutcome, pdfPages, pdfText, status } from '../e2e/helpers';
import { writeZip, type Entry } from '../e2e/zip';

interface Expectation {
  engine: 'pdflatex' | 'xelatex' | 'lualatex';
  mainFile: string;
  minPages: number;
  mustContain: string[];
}

const ENGINE_LABEL = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' } as const;
const NOT_PROJECT_FILES = new Set(['expect.json', 'LICENSE.md']);

function filesOf(dir: string, root = dir): Entry[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return filesOf(path, root);
    if (dir === root && NOT_PROJECT_FILES.has(name)) return [];
    return [{ path: relative(root, path), bytes: readFileSync(path) }];
  });
}

const corpus = import.meta.dirname;
const documents = readdirSync(corpus).filter((d) => statSync(join(corpus, d)).isDirectory());

for (const name of documents) {
  test(name, async ({ page }, testInfo) => {
    const expected = JSON.parse(readFileSync(join(corpus, name, 'expect.json'), 'utf8')) as Expectation;
    await page.goto('/projects');
    await page.getByTestId('import-zip-input').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip', buffer: writeZip(filesOf(join(corpus, name))) });
    await page.waitForURL(/\/p\//);

    const engine = page.getByRole('combobox', { name: 'Engine' });
    if ((await engine.textContent())?.trim() !== ENGINE_LABEL[expected.engine]) {
      await engine.click();
      await page.getByRole('option', { name: ENGINE_LABEL[expected.engine] }).click();
    }
    const main = page.getByRole('combobox', { name: 'Main file' });
    if ((await main.textContent())?.trim() !== expected.mainFile) {
      await main.click();
      await page.getByRole('option', { name: expected.mainFile, exact: true }).click();
    }
    // Let the compiles started by the import and the settings finish, then compile once more
    // with the final settings and wait for that result.
    await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
    await page.getByRole('button', { name: 'Recompile' }).click();
    await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') !== 'done', null, { polling: 'raf', timeout: 10_000 });
    await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
    await expectOutcome(page, 'ok');

    const pdf = await downloadPdf(page);
    await testInfo.attach(`${name}.pdf`, { body: pdf, contentType: 'application/pdf' });
    expect(pdfPages(pdf)).toBeGreaterThanOrEqual(expected.minPages);
    const text = pdfText(pdf);
    for (const needle of expected.mustContain) expect(text, needle).toContain(needle);
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  });
}
