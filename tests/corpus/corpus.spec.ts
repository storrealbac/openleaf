import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { COMPILE_TIMEOUT, downloadPdf, pdfPages, pdfText, status } from '../e2e/helpers';
import { writeZip, type Entry } from '../e2e/zip';
import { readTemplates, zipFiles } from '../../apps/web/scripts/templates';

interface Expectation {
  engine: 'pdflatex' | 'xelatex' | 'lualatex';
  mainFile: string;
  minPages: number;
  mustContain: string[];
  expectedFailure?: string;
  intermittentFailure?: { reason: string; logMatches: string[] };
  pages?: number;
}

async function rawLog(page: Page): Promise<string> {
  const panel = page.locator('[data-slot="compile-log"]');
  const toggle = panel.getByRole('button', { name: /^Log/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await panel.getByRole('tab', { name: 'Raw log' }).click();
  const pre = panel.locator('pre[aria-label="Raw log"]');
  return (await pre.count()) > 0 ? ((await pre.textContent()) ?? '') : '';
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

interface CorpusDocument {
  name: string;
  expected: () => Expectation;
  zip: () => Buffer;
}

const folders: CorpusDocument[] = readdirSync(corpus)
  .filter((d) => statSync(join(corpus, d)).isDirectory())
  .map((name) => ({
    name,
    expected: () => JSON.parse(readFileSync(join(corpus, name, 'expect.json'), 'utf8')) as Expectation,
    zip: () => writeZip(filesOf(join(corpus, name))),
  }));

const templateText = JSON.parse(readFileSync(join(corpus, 'templates.json'), 'utf8')) as Record<string, { mustContain: string[] } | undefined>;
const templates: CorpusDocument[] = readTemplates().map(({ record, files }) => ({
  name: `template-${record.id}`,
  expected: () => {
    const text = templateText[record.id];
    if (!text) throw new Error(`tests/corpus/templates.json has no entry for the template ${record.id}`);
    return { engine: record.engine, mainFile: record.mainFile, minPages: record.pages, pages: record.pages, mustContain: text.mustContain };
  },
  zip: () => Buffer.from(zipFiles(files)),
}));

for (const { name, expected: expectation, zip } of [...folders, ...templates]) {
  test(name, async ({ page }, testInfo) => {
    const expected = expectation();
    test.fail(expected.expectedFailure !== undefined, expected.expectedFailure);
    await page.goto('/projects');
    await page.getByTestId('import-zip-input').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip', buffer: zip() });
    await page.waitForURL(/\/p\//);

    const engine = page.getByRole('combobox', { name: 'Engine' });
    if ((await engine.textContent())?.trim() !== ENGINE_LABEL[expected.engine]) {
      await engine.click();
      await page.getByRole('option', { name: ENGINE_LABEL[expected.engine] }).click();
    }
    const main = page.getByRole('combobox', { name: 'Main file' });
    if ((await main.textContent())?.trim() !== expected.mainFile) {
      await main.click();
      await page.getByRole('option', { name: expected.mainFile, exact: true }).click({ timeout: 10_000 });
    }
    await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
    await page.getByRole('button', { name: 'Recompile' }).click();
    await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') !== 'done', null, { polling: 'raf', timeout: 10_000 });
    await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
    const log = await rawLog(page);
    writeFileSync(testInfo.outputPath(`${name}.log`), log);
    await testInfo.attach(`${name}.log`, { body: log, contentType: 'text/plain' });
    const known = expected.intermittentFailure;
    if (known && (await status(page).getAttribute('data-outcome')) !== 'ok' && known.logMatches.some((re) => new RegExp(re).test(log))) {
      test.fail(true, known.reason);
    }
    await expect(status(page)).toHaveAttribute('data-outcome', 'ok', { timeout: 1_000 });

    const pdf = await downloadPdf(page);
    await testInfo.attach(`${name}.pdf`, { body: pdf, contentType: 'application/pdf' });
    expect(pdfPages(pdf)).toBeGreaterThanOrEqual(expected.minPages);
    if (expected.pages !== undefined) expect(pdfPages(pdf), 'pages').toBe(expected.pages);
    const text = pdfText(pdf);
    for (const needle of expected.mustContain) expect(text, needle).toContain(needle);
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  });
}
