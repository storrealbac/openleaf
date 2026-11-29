// e2e 3: import the Review Focus zip (one top-level folder, __MACOSX junk, backslash
// paths, a Latin-1 .tex file), compile, export, import the export: same paths and bytes.
import { expect, test, type Page } from '@playwright/test';
import { bytesOf, expectOutcome } from './helpers';
import { readZip, writeZip } from './zip';

const enc = (s: string) => new TextEncoder().encode(s);
/** "Café" in Latin-1: not valid UTF-8, so it must come back byte for byte. */
const LATIN1 = new Uint8Array([...enc('% Notes en fran'), 0xe7, ...enc('ais: caf'), 0xe9, ...enc('\n')]);

const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Review Focus}
\input{chapters/intro}
\end{document}
`;

function fixture(): Buffer {
  return writeZip([
    { path: 'thesis/main.tex', bytes: enc(MAIN) },
    { path: 'thesis\\chapters\\intro.tex', bytes: enc('Introduction from a backslash path.\n') },
    { path: 'thesis/notes-latin1.tex', bytes: LATIN1 },
    { path: '__MACOSX/thesis/._main.tex', bytes: new Uint8Array([0, 5, 22, 7]) },
    { path: 'thesis/.DS_Store', bytes: new Uint8Array([0, 0, 0, 1]) },
  ]);
}

async function importZip(page: Page, name: string, zip: Buffer, skipped: number): Promise<void> {
  await page.goto('/projects');
  await page.getByTestId('import-zip-input').setInputFiles({ name, mimeType: 'application/zip', buffer: zip });
  if (skipped > 0) {
    const report = page.getByRole('dialog', { name: 'Import finished' });
    await expect(report).toContainText(`${skipped} files were skipped`);
    await report.getByRole('button', { name: 'Open project' }).click();
  }
  await page.waitForURL(/\/p\//);
}

async function exportZip(page: Page): Promise<Map<string, Buffer>> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export zip' }).click()]);
  return readZip(await bytesOf(download));
}

test('a real-world zip imports cleanly and round-trips byte for byte', async ({ page }, testInfo) => {
  await importZip(page, 'review-focus.zip', fixture(), 2);
  await expectOutcome(page, 'ok');
  await expect(page.getByRole('navigation', { name: 'Project files' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('imported.png') });

  const first = await exportZip(page);
  expect([...first.keys()].sort()).toEqual(['chapters/intro.tex', 'main.tex', 'notes-latin1.tex']);
  expect(Buffer.compare(first.get('notes-latin1.tex') ?? Buffer.alloc(0), Buffer.from(LATIN1))).toBe(0);
  expect(first.get('chapters/intro.tex')?.toString('utf8')).toBe('Introduction from a backslash path.\n');

  // Import the export as a second project; its export holds the same paths and bytes.
  const again = writeZip([...first].map(([path, bytes]) => ({ path, bytes })));
  await importZip(page, 'round-trip.zip', again, 0);
  await expectOutcome(page, 'ok');
  const second = await exportZip(page);
  expect([...second.keys()].sort()).toEqual([...first.keys()].sort());
  for (const [path, bytes] of first) expect(Buffer.compare(second.get(path) ?? Buffer.alloc(0), bytes), path).toBe(0);
});
