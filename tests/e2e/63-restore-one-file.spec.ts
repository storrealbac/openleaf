// e2e 63: restoring one file of a version leaves the other files as they are now.
import { expect, test } from '@playwright/test';
import { editorOf, exportFiles, fileRow, newFile } from './actions';
import { createProject, replaceText } from './helpers';
import { closeHistory, compareWith, comparison, fileItem, nameFromEditor, openHistory, restoreSelectedFile, selectVersion, versionNamed } from './history';

const MAIN_THEN = String.raw`\documentclass{article}
\begin{document}
\input{chapter}
Main text, first.
\end{document}
`;
const MAIN_NOW = String.raw`\documentclass{article}
\begin{document}
\input{chapter}
Main text, second.
\end{document}
`;

test('restoring one file leaves the other files as they are', async ({ page }) => {
  await createProject(page, 'Restore one file');
  await replaceText(page, MAIN_THEN);
  await newFile(page, 'chapter.tex');
  await page.keyboard.insertText('Chapter text, first.');
  await nameFromEditor(page, 'Both first');

  // Both files change after the version.
  await editorOf(page, 'chapter.tex').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('Chapter text, second.');
  await fileRow(page, 'main.tex').click();
  await replaceText(page, MAIN_NOW);

  const view = await openHistory(page);
  await selectVersion(versionNamed(view, 'Both first'));
  // Against the project as it is now: both files differ.
  await compareWith(page, 'Current state');
  await expect(comparison(view)).toContainText('Changes from “Both first”');
  await expect(comparison(view)).toContainText('to the current state');
  const chapter = fileItem(view, 'changed', 'chapter.tex');
  await expect(chapter).toBeVisible();
  await expect(fileItem(view, 'changed', 'main.tex')).toBeVisible();
  await chapter.click();
  await expect(chapter).toHaveAttribute('aria-current', 'true');

  const result = await restoreSelectedFile(page, 'chapter.tex');
  await expect(result).toContainText('chapter.tex was restored as it was in “Both first”');
  // Compared with now, the restored file is no longer listed; main.tex still is.
  await expect(fileItem(view, 'changed', 'chapter.tex')).toHaveCount(0);
  await expect(fileItem(view, 'changed', 'main.tex')).toBeVisible();
  await closeHistory(page);

  const files = await exportFiles(page);
  expect(files.get('chapter.tex')?.toString('utf8')).toBe('Chapter text, first.');
  expect(files.get('main.tex')?.toString('utf8')).toBe(MAIN_NOW);
});
