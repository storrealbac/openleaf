// e2e 14: rename and delete a folder with files in it, one of them open in the editor.
import { expect, test } from '@playwright/test';
import { editorOf, editorTab, exportFiles, fileRow, folderRow, newFile, pageErrors, renamePath, rowAction } from './actions';
import { createProject, cursorBeforeEndDocument, expectOutcome, expectPdfText } from './helpers';

test('rename and delete a folder whose file is open', async ({ page }, testInfo) => {
  const errors = pageErrors(page);
  await createProject(page, 'Rename folder');
  await newFile(page, 'chapters/b.tex');
  await page.keyboard.insertText('Second chapter.');
  await newFile(page, 'chapters/a.tex');
  await page.keyboard.insertText('First chapter.');

  // main.tex inputs a file of the folder, so the PDF shows it.
  await editorTab(page, 'main.tex').click();
  await cursorBeforeEndDocument(page);
  await page.keyboard.insertText('\\input{chapters/a}\n');
  await expectPdfText(page, 'First chapter.');

  // Rename the folder: both files move, the open editor follows.
  await renamePath(page, folderRow(page, 'chapters'), 'chapters', 'parts');
  await expect(folderRow(page, 'parts')).toBeVisible();
  await expect(fileRow(page, 'parts/a.tex')).toBeVisible();
  await expect(fileRow(page, 'parts/b.tex')).toBeVisible();
  await expect(folderRow(page, 'chapters')).toHaveCount(0);
  await expect(editorTab(page, 'parts/a.tex')).toBeVisible();
  await expect(editorTab(page, 'chapters/a.tex')).toHaveCount(0);

  await editorTab(page, 'parts/a.tex').click();
  const editor = editorOf(page, 'parts/a.tex');
  await expect(editor).toContainText('First chapter.');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' Edited after the move.');
  await page.screenshot({ path: testInfo.outputPath('folder-renamed.png') });

  let files = await exportFiles(page);
  expect([...files.keys()].sort()).toEqual(['main.tex', 'parts/a.tex', 'parts/b.tex']);
  expect(files.get('parts/a.tex')?.toString('utf8')).toBe('First chapter. Edited after the move.');
  expect(files.get('parts/b.tex')?.toString('utf8')).toBe('Second chapter.');

  // The \input still names the old folder: the compile fails until main.tex follows.
  await expectOutcome(page, 'latex-error');

  // Delete the folder: both files go, the open editor closes.
  await rowAction(page, folderRow(page, 'parts'), 'parts', 'Delete');
  const confirm = page.getByRole('alertdialog', { name: 'Delete parts?' });
  await expect(confirm).toContainText('The folder and the 2 files in it will be removed from the project.');
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect(folderRow(page, 'parts')).toHaveCount(0);
  await expect(editorTab(page, 'parts/a.tex')).toHaveCount(0);
  await expect(page.locator('[data-editor-path^="parts/"]')).toHaveCount(0);

  files = await exportFiles(page);
  expect([...files.keys()]).toEqual(['main.tex']);
  expect(errors).toEqual([]);
});
