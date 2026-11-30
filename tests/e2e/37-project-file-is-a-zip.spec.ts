// e2e 37: the project file in Drive is an ordinary zip. Unzipped, it holds every
// source at its own path with its exact bytes (a Latin-1 file included), plus the
// .project/ metadata; imported through "Import zip" like any zip, it gives the same
// project (the .project/ folder is skipped as a hidden folder).
import { expect, test } from '@playwright/test';
import { exportFiles } from './actions';
import { expectOutcome } from './helpers';
import { saveToDrive, signIn, simContent, simReset, useDrive, waitForOneFile } from './drive';
import { readZip, writeZip } from './zip';

const enc = (s: string) => new TextEncoder().encode(s);
const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Zipped Zebra Finches}
\input{chapters/intro}
\input{notes-latin1}
\end{document}
`;
const INTRO = 'Introduction in a folder.\n';
/** "Café" in Latin-1: not valid UTF-8, so it must come back byte for byte. */
const LATIN1 = new Uint8Array([...enc('% Notes en fran'), 0xe7, ...enc('ais: caf'), 0xe9, ...enc('\n')]);

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('the Drive file unzips to the sources at their paths and imports as a plain zip', async ({ page, request }) => {
  await page.goto('/projects');
  const zip = writeZip([
    { path: 'main.tex', bytes: enc(MAIN) },
    { path: 'chapters/intro.tex', bytes: enc(INTRO) },
    { path: 'notes-latin1.tex', bytes: LATIN1 },
  ]);
  await page.getByTestId('import-zip-input').setInputFiles({ name: 'Drive zip.zip', mimeType: 'application/zip', buffer: zip });
  await page.waitForURL(/\/p\//);
  await expectOutcome(page, 'ok');
  await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');

  await page.goto('/projects');
  await signIn(page);
  await saveToDrive(page, 'Drive zip');
  const file = await waitForOneFile(request, 'Drive zip.texproj');

  const bytes = await simContent(request, file.id);
  const entries = readZip(bytes);
  expect(entries.get('main.tex')?.toString('utf8')).toBe(MAIN);
  expect(entries.get('chapters/intro.tex')?.toString('utf8')).toBe(INTRO);
  expect(Buffer.compare(entries.get('notes-latin1.tex') ?? Buffer.alloc(0), Buffer.from(LATIN1))).toBe(0);
  expect(entries.has('.project/document.bin')).toBe(true);
  const manifest = JSON.parse(entries.get('.project/manifest.json')?.toString('utf8') ?? '{}') as Record<string, unknown>;
  expect(manifest).toMatchObject({ format: 1, name: 'Drive zip', mainFile: 'main.tex', engine: 'pdflatex' });
  expect(typeof manifest['savedAt']).toBe('number');
  // Only sources and the metadata: no compile output, no blobs for a project without old versions.
  expect([...entries.keys()].filter((p) => !p.startsWith('.project/')).sort()).toEqual(['chapters/intro.tex', 'main.tex', 'notes-latin1.tex']);

  // Import the downloaded file itself, renamed .zip, as any zip: the metadata is skipped, the sources come in.
  await page.getByTestId('import-zip-input').setInputFiles({ name: 'From Drive.zip', mimeType: 'application/zip', buffer: bytes });
  const report = page.getByRole('dialog', { name: 'Import finished' });
  await expect(report).toContainText('2 files were skipped');
  await expect(report).toContainText('.project/document.bin');
  await report.getByRole('button', { name: 'Open project' }).click();
  await page.waitForURL(/\/p\//);
  await expectOutcome(page, 'ok');
  const imported = await exportFiles(page);
  expect([...imported.keys()].sort()).toEqual(['chapters/intro.tex', 'main.tex', 'notes-latin1.tex']);
  for (const [path, b] of imported) expect(Buffer.compare(b, entries.get(path) ?? Buffer.alloc(0)), path).toBe(0);
});
