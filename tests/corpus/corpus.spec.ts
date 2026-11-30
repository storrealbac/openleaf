// The template corpus: each folder here is imported as a zip through the projects
// page, compiled with the real engine, and its PDF checked against expect.json
// (at least `minPages` pages, every `mustContain` string in pdftotext's output).
// The templates of the gallery (apps/web/templates/<id>/) are corpus documents too,
// named `template-<id>`: the zip the app ships, the engine and main file of its
// template.json, exactly its `pages`, and the strings of tests/corpus/templates.json.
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
  /** Set when the document is known not to compile: the reason, with the bug it waits on. */
  expectedFailure?: string;
  /**
   * Set when the document fails only some of the time: the reason, and regular expressions
   * for the logs of the known failure. A failing run whose log matches one is an expected
   * failure; any other failure still fails the test, and a pass passes.
   */
  intermittentFailure?: { reason: string; logMatches: string[] };
  /** Set for a template: the PDF must have exactly this many pages. */
  pages?: number;
}

/** Opens the log panel's raw tab and returns the log text, or '' when there is none. */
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

/** What each template's PDF must contain, by template id. */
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
    // A known failure stays in the corpus and must keep failing until its cause is fixed.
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
      // The option is there at once or never (the file was not taken as a text file).
      await page.getByRole('option', { name: expected.mainFile, exact: true }).click({ timeout: 10_000 });
    }
    // Let the compiles started by the import and the settings finish, then compile once more
    // with the final settings and wait for that result.
    await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
    await page.getByRole('button', { name: 'Recompile' }).click();
    await page.waitForFunction(() => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') !== 'done', null, { polling: 'raf', timeout: 10_000 });
    await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
    // Keep the engine's log with the result: it names the cause when a document fails.
    const log = await rawLog(page);
    writeFileSync(testInfo.outputPath(`${name}.log`), log);
    await testInfo.attach(`${name}.log`, { body: log, contentType: 'text/plain' });
    const known = expected.intermittentFailure;
    if (known && (await status(page).getAttribute('data-outcome')) !== 'ok' && known.logMatches.some((re) => new RegExp(re).test(log))) {
      test.fail(true, known.reason);
    }
    // data-outcome is set in the same render as data-status="done": it is final here.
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
