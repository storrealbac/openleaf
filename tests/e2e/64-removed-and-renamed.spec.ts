// e2e 64: between two versions, a file renamed and edited is one "renamed" entry
// with its diff (not a removal and an addition), and a removed file is listed as
// removed. Restoring the older version brings the removed file back and the
// renamed one back to its old name and text.
import { expect, test } from '@playwright/test';
import { editorOf, exportFiles, fileRow, newFile, renamePath, rowAction } from './actions';
import { createProject } from './helpers';
import {
  closeHistory,
  compareWith,
  diff,
  fileItem,
  nameFromEditor,
  openHistory,
  restoreSelectedVersion,
  selectVersion,
  versionNamed,
} from './history';

test('a renamed and edited file shows as renamed with its diff; a removed file comes back on restore', async ({ page }) => {
  await createProject(page, 'Renamed and removed');
  await newFile(page, 'notes.tex');
  await page.keyboard.insertText('Notes to keep.');
  await newFile(page, 'chapter.tex');
  await page.keyboard.insertText('Chapter line one.\nChapter line two.\n');
  await nameFromEditor(page, 'Start');

  // notes.tex removed; chapter.tex moved into a folder and edited.
  await rowAction(page, fileRow(page, 'notes.tex'), 'notes.tex', 'Delete');
  await page.getByRole('alertdialog', { name: 'Delete notes.tex?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(fileRow(page, 'notes.tex')).toHaveCount(0);
  await renamePath(page, fileRow(page, 'chapter.tex'), 'chapter.tex', 'chapters/one.tex');
  await expect(fileRow(page, 'chapters/one.tex')).toBeVisible();
  const moved = editorOf(page, 'chapters/one.tex');
  await moved.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('Chapter line three.\n');
  await expect(moved).toContainText('Chapter line three.');
  await nameFromEditor(page, 'Moved');

  const view = await openHistory(page);
  await selectVersion(versionNamed(view, 'Moved'));
  await compareWith(page, /^Start \(/);
  const renamed = fileItem(view, 'renamed', 'chapters/one.tex');
  await expect(renamed).toBeVisible();
  await expect(renamed).toContainText('from chapter.tex');
  await expect(fileItem(view, 'removed', 'notes.tex')).toBeVisible();
  // One entry for the moved file, not a removal and an addition.
  await expect(view.locator('[data-slot="history-file"][data-path="chapter.tex"]')).toHaveCount(0);
  await expect(fileItem(view, 'added', 'chapters/one.tex')).toHaveCount(0);

  await renamed.click();
  await expect(renamed).toHaveAttribute('aria-current', 'true');
  await expect(diff(view).locator('.cm-changedLine', { hasText: 'Chapter line three.' })).toHaveCount(1);

  // The removed file: everything removed.
  await fileItem(view, 'removed', 'notes.tex').click();
  await expect(diff(view).getByText('Removed file', { exact: true })).toBeVisible();

  // Restore "Start": notes.tex comes back, the chapter goes back to its name and text.
  await selectVersion(versionNamed(view, 'Start'));
  await restoreSelectedVersion(page);
  await closeHistory(page);
  await expect(fileRow(page, 'notes.tex')).toBeVisible();
  await expect(fileRow(page, 'chapter.tex')).toBeVisible();
  await expect(fileRow(page, 'chapters/one.tex')).toHaveCount(0);
  const files = await exportFiles(page);
  expect([...files.keys()].sort()).toEqual(['chapter.tex', 'main.tex', 'notes.tex']);
  expect(files.get('notes.tex')?.toString('utf8')).toBe('Notes to keep.');
  expect(files.get('chapter.tex')?.toString('utf8')).toBe('Chapter line one.\nChapter line two.\n');
});
