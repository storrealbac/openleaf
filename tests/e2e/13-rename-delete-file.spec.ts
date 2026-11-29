// e2e 13: a renamed file's open editor keeps working under the new name; a deleted
// file's editor closes.
import { expect, test } from '@playwright/test';
import { editorOf, editorTab, exportFiles, fileRow, newFile, pageErrors, renamePath, rowAction } from './actions';
import { createProject } from './helpers';

test('rename and delete a file that is open in the editor', async ({ page }, testInfo) => {
  const errors = pageErrors(page);
  await createProject(page, 'Rename file');
  await newFile(page, 'notes.tex');
  await expect(editorOf(page, 'notes.tex')).toBeFocused();
  await page.keyboard.insertText('Before the rename.');

  await renamePath(page, fileRow(page, 'notes.tex'), 'notes.tex', 'chapters/notes.tex');
  await expect(fileRow(page, 'chapters/notes.tex')).toBeVisible();
  await expect(fileRow(page, 'notes.tex')).toHaveCount(0);
  await expect(editorTab(page, 'chapters/notes.tex')).toBeVisible();
  await expect(editorTab(page, 'notes.tex')).toHaveCount(0);

  // The same editor, now under the new name, still edits the file.
  const editor = editorOf(page, 'chapters/notes.tex');
  await expect(editor).toContainText('Before the rename.');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' After the rename.');
  await page.screenshot({ path: testInfo.outputPath('renamed.png') });

  const files = await exportFiles(page);
  expect([...files.keys()].sort()).toEqual(['chapters/notes.tex', 'main.tex']);
  expect(files.get('chapters/notes.tex')?.toString('utf8')).toBe('Before the rename. After the rename.');

  // Delete it: the editor and its tab close; main.tex is shown.
  await rowAction(page, fileRow(page, 'chapters/notes.tex'), 'chapters/notes.tex', 'Delete');
  const confirm = page.getByRole('alertdialog', { name: 'Delete chapters/notes.tex?' });
  await expect(confirm).toContainText('The file will be removed from the project.');
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect(fileRow(page, 'chapters/notes.tex')).toHaveCount(0);
  await expect(editorTab(page, 'chapters/notes.tex')).toHaveCount(0);
  await expect(page.locator('[data-editor-path="chapters/notes.tex"]')).toHaveCount(0);
  await expect(page.locator('[data-editor-path]:not([hidden])')).toHaveAttribute('data-editor-path', 'main.tex');

  expect([...(await exportFiles(page)).keys()]).toEqual(['main.tex']);
  expect(errors).toEqual([]);
});
