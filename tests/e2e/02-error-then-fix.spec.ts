// e2e 2: an undefined command shows an error on its line in the log; clicking it
// reveals the line; removing it clears the error. Since M4d a compile goes on past
// errors by default: the PDF shown is the new one, with the text after the error,
// not greyed, and says it compiled with errors. (With "stop at the first error" the
// last good PDF stays, marked as such: e2e 82.)
import { expect, test } from '@playwright/test';
import { pdfPane } from './compile-tools';
import { createProject, cursorBeforeEndDocument, editor, expectOutcome, expectPdfText, status } from './helpers';

test('a LaTeX error points at its line, and the PDF goes on past it', async ({ page }, testInfo) => {
  await createProject(page, 'Error test');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('Good text.\n');
  await expectPdfText(page, 'Good text.');

  // main.tex: 1 \documentclass, 2 \title, 3 \begin{document}, 4 \maketitle, 5 (empty), 6 Good text.,
  // 7 \undefinedmacro, 8 After the error.
  // Downloading the PDF moved focus to the toolbar: back into the editor.
  await cursorBeforeEndDocument(page);
  // Escape closes the completion list, so Enter does not pick a known command.
  await page.keyboard.type('\\undefinedmacro');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.keyboard.type('After the error.');
  await page.keyboard.press('Enter');
  await expectOutcome(page, 'latex-error');
  // The new PDF, with the text after the error: TeX went on past it.
  await expectPdfText(page, 'After the error.');
  await expect(status(page)).toContainText('1 LaTeX error');
  await expect(status(page)).toHaveAttribute('data-pdf-fresh', 'true');
  // Not greyed and not called old; said to have an error.
  await expect(page.locator('[data-stale]')).toHaveCount(0);
  await expect(pdfPane(page)).toHaveAttribute('data-pdf', 'errors');
  await expect(page.locator('[data-slot="pdf-page"]').first()).toBeVisible();
  await expect(page.getByText('Compiled with 1 error. Parts of the PDF may be missing or wrong.')).toBeVisible();
  await expect(page.getByText('Showing the last PDF that compiled.')).toHaveCount(0);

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
  await expect(pdfPane(page)).toHaveAttribute('data-pdf', 'fresh');
  await expect(page.locator('[data-slot="pdf-banner"]')).toHaveCount(0);
  await expect(log.getByText('0 errors')).toBeVisible();
  await expect(log.getByRole('button', { name: /Undefined control sequence/ })).toHaveCount(0);
});
