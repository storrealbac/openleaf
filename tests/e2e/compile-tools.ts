import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, type Locator, type Page } from '@playwright/test';
import { COMPILE_TIMEOUT, status } from './helpers';
import { crc32, writeZip } from './zip';

const scratch = mkdtempSync(join(tmpdir(), 'e2e-compile-tools-'));
const enc = (s: string) => new TextEncoder().encode(s);

export async function importAndCompile(page: Page, name: string, files: Record<string, string | Uint8Array>): Promise<void> {
  const zip = writeZip(Object.entries(files).map(([path, body]) => ({ path, bytes: typeof body === 'string' ? enc(body) : body })));
  await page.goto('/projects');
  await page.getByTestId('import-zip-input').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip', buffer: zip });
  await page.waitForURL(/\/p\//);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
}

export const pdfPane = (page: Page): Locator => page.locator('[data-slot="pdf-pane"]');

export async function expectLocateReady(page: Page): Promise<void> {
  await expect(pdfPane(page)).toHaveAttribute('data-locate', 'ready', { timeout: COMPILE_TIMEOUT });
}

export async function finishedCompiles(page: Page): Promise<number> {
  return Number((await status(page).getAttribute('data-compiles')) ?? '0');
}

export async function expectCompiledAfter(page: Page, before: number): Promise<void> {
  await expect.poll(() => finishedCompiles(page), { timeout: COMPILE_TIMEOUT }).toBeGreaterThan(before);
  await expect(status(page)).toHaveAttribute('data-status', 'done', { timeout: COMPILE_TIMEOUT });
}

export const choicesButton = (page: Page): Locator => page.locator('[data-slot="compile-choices"]');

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

export const choicesNote = (page: Page): Locator => page.locator('[data-slot="compile-choices-note"]');

export const locateNotice = (page: Page): Locator => page.locator('[data-slot="locate-notice"]');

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

export function pdfImageCount(pdf: Buffer): number {
  const path = join(scratch, `${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  writeFileSync(path, pdf);
  const list = execFileSync('pdfimages', ['-list', path], { encoding: 'utf8' });
  return list.split('\n').slice(2).filter((l) => l.trim() !== '').length;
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

export function noisePng(side: number): Buffer {
  let seed = 0x2545f491;
  const raw = Buffer.alloc(side * (side * 3 + 1));
  for (let row = 0, at = 0; row < side; row++) {
    raw[at++] = 0;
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
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}
