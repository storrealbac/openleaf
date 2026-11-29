// e2e 2: an undefined command shows an error on its line in the log; clicking it
// reveals the line; the previous PDF stays shown (marked stale); removing it clears the error.
import { expect, test } from '@playwright/test';
import { createProject, cursorBeforeEndDocument, editor, expectOutcome, expectPdfText, status } from './helpers';

test('a LaTeX error points at its line and keeps the last good PDF', async ({ page }, testInfo) => {
  await createProject(page, 'Error test');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('Good text.\n');
  await expectPdfText(page, 'Good text.');

  // main.tex: 1 \documentclass, 2 \title, 3 \begin{document}, 4 \maketitle, 5 (empty), 6 Good text., 7 here.
  // Downloading the PDF moved focus to the toolbar: back into the editor.
  await cursorBeforeEndDocument(page);
  // Escape closes the completion list, so Enter does not pick a known command.
  await page.keyboard.type('\\undefinedmacro');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expectOutcome(page, 'latex-error');
  await expect(status(page)).toContainText('1 LaTeX error');
  // The PDF from before the error is still there, marked as stale.
  await expect(page.locator('[data-stale]')).toBeVisible();
  await expect(page.locator('[data-slot="pdf-page"]').first()).toBeVisible();
  await expect(page.getByText('Showing the last PDF that compiled.')).toBeVisible();

  await status(page).click();
  const log = page.locator('[data-slot="compile-log"]');
  const item = log.getByRole('button', { name: /Undefined control sequence/ });
  await expect(item).toContainText('main.tex, line 7');
  await page.screenshot({ path: testInfo.outputPath('latex-error.png') });

  // Move away, then jump back from the log.
  await page.keyboard.press('ControlOrMeta+Home');
  await item.click();
  await expect(editor(page)).toBeFocused();
  const cursorLine = page.locator('[data-editor-path]:not([hidden]) .cm-activeLine');
  await expect(cursorLine).toHaveText('\\undefinedmacro');

  // Remove the line: the error clears.
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Backspace');
  await expectOutcome(page, 'ok');
  await expect(page.locator('[data-stale]')).toHaveCount(0);
  await expect(log.getByText('0 errors')).toBeVisible();
  await expect(log.getByRole('button', { name: /Undefined control sequence/ })).toHaveCount(0);
});
