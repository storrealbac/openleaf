import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Download, type Locator, type Page } from '@playwright/test';

/** Engine downloads and first compiles: generous, but bounded. */
export const COMPILE_TIMEOUT = 120_000;

export const status = (page: Page): Locator => page.locator('[data-slot="compile-status"]');

/** Waits until the latest compile finished with the given outcome. */
export async function expectOutcome(page: Page, outcome: 'ok' | 'latex-error' | 'no-main-file' | 'network-error'): Promise<void> {
  await expect(status(page)).toHaveAttribute('data-outcome', outcome, { timeout: COMPILE_TIMEOUT });
}

/** Creates a blank project from the projects page and waits for its first compile. */
export async function createProject(page: Page, name: string): Promise<void> {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().click();
  const input = page.getByLabel('Project name');
  await input.fill(name);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expectOutcome(page, 'ok');
}

/** The editor of the file shown in the editor pane. */
export function editor(page: Page): Locator {
  return page.locator('[data-editor-path]:not([hidden]) .cm-content');
}

/**
 * The visible editor's text as the file holds it, line by line: without the caret labels of
 * other people and the struck-through deletions of track changes, which the editor draws inside
 * the lines. CodeMirror keeps short documents fully rendered.
 */
export async function documentText(page: Page): Promise<string> {
  return editor(page).evaluate((el) =>
    [...el.querySelectorAll('.cm-line')]
      .map((line) => {
        const copy = line.cloneNode(true) as HTMLElement;
        for (const extra of copy.querySelectorAll('.cm-remoteCaret, .cm-review-deletion')) extra.remove();
        return copy.textContent ?? '';
      })
      .join('\n'),
  );
}

/** Places the cursor at the start of the line holding `\end{document}` in the visible editor. */
export async function cursorBeforeEndDocument(page: Page): Promise<void> {
  const line = page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: '\\end{document}' });
  await line.click();
  await page.keyboard.press('Home');
}

/** Replaces the whole text of the visible editor. */
export async function replaceText(page: Page, text: string): Promise<void> {
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(text);
}

const scratch = mkdtempSync(join(tmpdir(), 'e2e-pdf-'));

/** Saves a download and returns its bytes. */
export async function bytesOf(download: Download): Promise<Buffer> {
  const path = join(scratch, `${Date.now()}-${download.suggestedFilename()}`);
  await download.saveAs(path);
  return readFileSync(path);
}

/** Downloads the current PDF through the top bar. */
export async function downloadPdf(page: Page): Promise<Buffer> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download PDF' }).click()]);
  return bytesOf(download);
}

/** Text of a PDF, with pdftotext. */
export function pdfText(pdf: Buffer): string {
  const path = join(scratch, `${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  writeFileSync(path, pdf);
  return execFileSync('pdftotext', ['-enc', 'UTF-8', path, '-'], { encoding: 'utf8' });
}

/** Page count of a PDF, with pdfinfo. */
export function pdfPages(pdf: Buffer): number {
  const path = join(scratch, `${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  writeFileSync(path, pdf);
  const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
  return Number(/Pages:\s+(\d+)/.exec(info)?.[1] ?? 0);
}

/** Polls the downloaded PDF's text until it contains `text`. */
export async function expectPdfText(page: Page, text: string): Promise<void> {
  await expect
    .poll(async () => pdfText(await downloadPdf(page)), { timeout: COMPILE_TIMEOUT, intervals: [1000, 2000, 3000] })
    .toContain(text);
}
