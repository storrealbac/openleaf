// e2e 23: a Latin-1 main file (\usepackage[latin1]{inputenc}) imports as text in
// windows-1252: it is the main file, it compiles, the editor says it is not UTF-8,
// it exports byte for byte while unedited and in windows-1252 once edited, and a
// character windows-1252 cannot hold is reported in the log, not lost silently.
import { expect, test } from '@playwright/test';
import { exportFiles } from './actions';
import { cursorBeforeEndDocument, editor, expectOutcome, expectPdfText } from './helpers';
import { writeZip } from './zip';

/** Latin-1 bytes of `s`, whose characters are all below U+0100. */
const latin1 = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));

const MAIN = String.raw`\documentclass{article}
\usepackage[latin1]{inputenc}
\usepackage[T1]{fontenc}
\begin{document}
Universität zu Lübeck, Größe.
\end{document}
`;

test('a Latin-1 main file compiles, keeps its encoding and reports what it cannot hold', async ({ page }, testInfo) => {
  const bytes = latin1(MAIN);
  await page.goto('/projects');
  await page.getByTestId('import-zip-input').setInputFiles({ name: 'latin1.zip', mimeType: 'application/zip', buffer: writeZip([{ path: 'talk.tex', bytes }]) });
  await page.waitForURL(/\/p\//);
  await expectOutcome(page, 'ok');
  await expect(page.getByRole('combobox', { name: 'Main file' })).toContainText('talk.tex');
  await expectPdfText(page, 'Universität zu Lübeck, Größe.');
  await expect(editor(page)).toContainText('Universität zu Lübeck');
  await expect(page.locator('[data-slot="file-encoding"]')).toHaveText('Latin-1');
  await page.screenshot({ path: testInfo.outputPath('latin1-editor.png') });

  // Unedited: byte for byte.
  const unedited = await exportFiles(page);
  expect(Buffer.compare(unedited.get('talk.tex') ?? Buffer.alloc(0), Buffer.from(bytes))).toBe(0);

  // "§" exists in windows-1252 (and in Latin-1, which inputenc reads); "你" does not and becomes "?".
  await cursorBeforeEndDocument(page);
  await page.keyboard.insertText('Section § and 你.\n');
  await expectPdfText(page, 'and ?.');
  await page.getByRole('button', { name: 'Show the log' }).click();
  await expect(page.getByRole('list', { name: 'Errors and warnings' })).toContainText(
    '1 character cannot be written in Windows-1252, the encoding of this file, and was replaced with “?”.',
  );
  await expect(page.getByRole('list', { name: 'Errors and warnings' })).toContainText('talk.tex, line 6');

  const edited = (await exportFiles(page)).get('talk.tex') ?? Buffer.alloc(0);
  const expected = Buffer.from(latin1(MAIN.replace('\\end{document}', 'Section § and ?.\n\\end{document}')));
  expect(Buffer.compare(edited, expected)).toBe(0);

  // The encoding survives a reload.
  await page.reload();
  await expectOutcome(page, 'ok');
  await expect(page.locator('[data-slot="file-encoding"]')).toHaveText('Latin-1');
});
