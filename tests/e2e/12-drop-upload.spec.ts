// e2e 12: files dropped on the file tree are added to the project; a dropped file
// whose path exists asks "Replace?": cancel keeps the old file, Replace takes the new one.
import { expect, test } from '@playwright/test';
import { dropFiles, editorOf, exportFiles, fileRow, text, treeSection } from './actions';
import { createProject, expectOutcome, expectPdfText } from './helpers';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

test('dropping files on the tree uploads them, and asks before replacing one', async ({ page }, testInfo) => {
  await createProject(page, 'Drop upload');
  const target = treeSection(page);

  await dropFiles(target, [
    { name: 'chapter.tex', bytes: text('Dropped chapter text.\n') },
    { name: 'figure.png', bytes: PNG, type: 'image/png' },
  ]);
  await expect(page.getByText('2 files added.')).toBeVisible();
  await expect(fileRow(page, 'chapter.tex')).toBeVisible();
  await expect(fileRow(page, 'figure.png')).toBeVisible();

  // A path that exists: cancel keeps the old file.
  const replacement = String.raw`\documentclass{article}
\begin{document}
Replaced by a drop.
\end{document}
`;
  await dropFiles(target, [{ name: 'main.tex', bytes: text(replacement) }]);
  const ask = page.getByRole('alertdialog', { name: 'Replace main.tex?' });
  await expect(ask).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('replace.png') });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeHidden();
  await expect(editorOf(page, 'main.tex')).not.toContainText('Replaced by a drop.');

  // Again, and replace: the editor shows the new text and the PDF follows.
  await dropFiles(target, [{ name: 'main.tex', bytes: text(replacement) }]);
  await ask.getByRole('button', { name: 'Replace' }).click();
  await expect(page.getByText('1 file added.')).toBeVisible();
  await expect(editorOf(page, 'main.tex')).toContainText('Replaced by a drop.');
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Replaced by a drop.');

  const files = await exportFiles(page);
  expect([...files.keys()].sort()).toEqual(['chapter.tex', 'figure.png', 'main.tex']);
  expect(files.get('main.tex')?.toString('utf8')).toBe(replacement);
  expect(Buffer.compare(files.get('figure.png') ?? Buffer.alloc(0), Buffer.from(PNG))).toBe(0);
});
