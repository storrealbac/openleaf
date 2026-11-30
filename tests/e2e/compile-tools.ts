// Shared steps of e2e 80 to 85: compile tools (apps/web/app/features/compile-tools).
//
// Source to PDF: the editor's "Show in PDF" (Ctrl/Cmd+Alt+Enter, or the button of
// that name above the editor) rings the box in the PDF (`[data-slot="pdf-highlight"]`
// inside its `[data-slot="pdf-page"]`) for about two seconds. PDF to source: a
// double click on a page opens the file, puts the cursor on the line, rings it
// (`.cm-revealedLine`) and gives the editor the focus. A jump that finds nothing
// says so at the foot of the pane (`[data-slot="locate-notice"]`). The PDF pane
// says when its SyncTeX data is read: `data-locate="ready"` on `[data-slot="pdf-pane"]`.
// The compile choices are the menu "Compile options" beside Recompile; the
// compile status counts finished compiles in `data-compiles`.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, type Locator, type Page } from '@playwright/test';
import { COMPILE_TIMEOUT, status } from './helpers';
import { writeZip } from './zip';

const scratch = mkdtempSync(join(tmpdir(), 'e2e-compile-tools-'));
const enc = (s: string) => new TextEncoder().encode(s);

/** Imports a project from a zip of these files (text or bytes) through the projects page and waits for its first compile to end. */
export async function importProject(page: Page, name: string, files: Record<string, string | Uint8Array>): Promise<void> {
  const zip = writeZip(Object.entries(files).map(([path, body]) => ({ path, bytes: typeof body === 'string' ? enc(body) : body })));
  await page.goto('/projects');
  await page.getByTestId('import-zip-input').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip', buffer: zip });
  await page.waitForURL(/\/p\//);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
}

/** The PDF pane. */
export const pdfPane = (page: Page): Locator => page.locator('[data-slot="pdf-pane"]');

/** Waits until the SyncTeX data of the PDF shown is read. */
export async function expectLocateReady(page: Page): Promise<void> {
  await expect(pdfPane(page)).toHaveAttribute('data-locate', 'ready', { timeout: COMPILE_TIMEOUT });
}

/** The compiles finished so far on this page. */
export async function finishedCompiles(page: Page): Promise<number> {
  return Number((await status(page).getAttribute('data-compiles')) ?? '0');
}

/** Waits until more than `before` compiles have finished. */
export async function expectCompiledAfter(page: Page, before: number): Promise<void> {
  await expect.poll(() => finishedCompiles(page), { timeout: COMPILE_TIMEOUT }).toBeGreaterThan(before);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
}

/** The "Compile options" menu button (its name says "(changed)" while a choice is not the default). */
export const choicesButton = (page: Page): Locator => page.locator('[data-slot="compile-choices"]');

/** Sets a compile choice through the menu, waits for the compile it starts, and closes the menu. */
export async function setChoice(page: Page, name: 'Stop at the first error' | 'Draft mode', on: boolean): Promise<void> {
  const before = await finishedCompiles(page);
  await choicesButton(page).click();
  const item = page.getByRole('menuitemcheckbox', { name, exact: true });
  await expect(item).toBeVisible();
  const checked = (await item.getAttribute('aria-checked')) === 'true';
  if (checked !== on) {
    await item.click();
    await expect(item).toHaveAttribute('aria-checked', String(on));
  }
  await page.keyboard.press('Escape');
  await expect(item).toBeHidden();
  if (checked !== on) await expectCompiledAfter(page, before);
}

/** Reads the state of both choices from the menu, then closes it. */
export async function readChoices(page: Page): Promise<{ stop: boolean; draft: boolean }> {
  await choicesButton(page).click();
  const stop = page.getByRole('menuitemcheckbox', { name: 'Stop at the first error', exact: true });
  const draft = page.getByRole('menuitemcheckbox', { name: 'Draft mode', exact: true });
  await expect(stop).toBeVisible();
  const out = { stop: (await stop.getAttribute('aria-checked')) === 'true', draft: (await draft.getAttribute('aria-checked')) === 'true' };
  await page.keyboard.press('Escape');
  await expect(stop).toBeHidden();
  return out;
}

/** The words above the PDF that name the choices not at their default. */
export const choicesNote = (page: Page): Locator => page.locator('[data-slot="compile-choices-note"]');

/** The quiet note of a jump that found nothing. */
export const locateNotice = (page: Page): Locator => page.locator('[data-slot="locate-notice"]');

/** Presses "Show in PDF" (Ctrl+Alt+Enter, Cmd+Option+Enter on macOS) in the focused editor. */
export async function pressShowInPdf(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Alt+Enter');
}

interface PdfWord {
  page: number;
  text: string;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  pageWidth: number;
  pageHeight: number;
}

/** Every word of a PDF with its box, from `pdftotext -bbox` (points, from the top left of its page). */
export function pdfWords(pdf: Buffer): PdfWord[] {
  const path = join(scratch, `${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  writeFileSync(path, pdf);
  const html = execFileSync('pdftotext', ['-bbox', '-enc', 'UTF-8', path, '-'], { encoding: 'utf8' });
  const out: PdfWord[] = [];
  let pageNumber = 0;
  let size = { width: 0, height: 0 };
  for (const m of html.matchAll(/<page width="([\d.]+)" height="([\d.]+)">|<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)) {
    if (m[1] !== undefined) {
      pageNumber++;
      size = { width: Number(m[1]), height: Number(m[2]) };
    } else {
      out.push({ page: pageNumber, text: m[7] ?? '', xMin: Number(m[3]), yMin: Number(m[4]), xMax: Number(m[5]), yMax: Number(m[6]), pageWidth: size.width, pageHeight: size.height });
    }
  }
  return out;
}

/**
 * Double-clicks `word` where the viewer draws it: its box from the PDF's own text
 * (pdftotext), scaled to the page element on screen. The viewer has no text layer,
 * so the word cannot be found in the page's DOM.
 */
export async function doubleClickWord(page: Page, pdf: Buffer, word: string): Promise<void> {
  const found = pdfWords(pdf).find((w) => w.text === word);
  if (!found) throw new Error(`"${word}" is not a word of the PDF`);
  const pageEl = page.locator(`[data-slot="pdf-page"][data-page="${found.page}"]`);
  await pageEl.scrollIntoViewIfNeeded();
  await expect(pageEl).toHaveAttribute('data-rendered', '');
  const box = await pageEl.boundingBox();
  if (!box) throw new Error('the page has no box');
  const k = box.width / found.pageWidth;
  await page.mouse.dblclick(box.x + ((found.xMin + found.xMax) / 2) * k, box.y + ((found.yMin + found.yMax) / 2) * k);
}

/** How many images a PDF draws, from `pdfimages -list` (one line per image after the two header lines). */
export function pdfImageCount(pdf: Buffer): number {
  const path = join(scratch, `${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  writeFileSync(path, pdf);
  const list = execFileSync('pdfimages', ['-list', path], { encoding: 'utf8' });
  return list.split('\n').slice(2).filter((l) => l.trim() !== '').length;
}

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const body = Buffer.concat([head.subarray(4), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head.subarray(0, 4), body, crc]);
}

/**
 * A valid PNG of `side` x `side` pixels of noise (8-bit RGB, no alpha): it does not
 * compress, so its bytes in a PDF are about side² x 3. Seeded, so every run makes
 * the same image.
 */
export function noisePng(side: number): Buffer {
  let seed = 0x2545f491;
  const raw = Buffer.alloc(side * (side * 3 + 1));
  for (let row = 0, at = 0; row < side; row++) {
    raw[at++] = 0; // filter: none
    for (let i = 0; i < side * 3; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      raw[at++] = seed & 0xff;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}
