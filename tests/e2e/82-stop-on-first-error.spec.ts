import { expect, test } from '@playwright/test';
import { choicesButton, choicesNote, expectCompiledAfter, finishedCompiles, pdfPane, setChoice } from './compile-tools';
import { createProject, downloadPdf, expectOutcome, expectPdfText, pdfText, replaceText, status } from './helpers';

const doc = (body: string) => String.raw`\documentclass{article}
\begin{document}
${body}
\end{document}
`;
const GOOD = doc('Before the error.');
const WITH_ERROR = doc('Before the error.\n\\undefinedmacro After the error.');
const FIXED = doc('Before the error.\nFixed text.');
const NEW_ERROR = doc('Before the error.\nFixed text.\n\\undefinedmacro Kept out.');

test('by default the PDF goes on past an error; with "stop at the first error" the last good PDF stays', async ({ page }, testInfo) => {
  await createProject(page, 'Stop on error');
  await replaceText(page, GOOD);
  await expectPdfText(page, 'Before the error.');

  await replaceText(page, WITH_ERROR);
  await expectOutcome(page, 'latex-error');
  await expectPdfText(page, 'After the error.');
  await expect(status(page)).toHaveAttribute('data-pdf-fresh', 'true');
  await expect(pdfPane(page)).toHaveAttribute('data-pdf', 'errors');
  await expect(page.locator('[data-stale]')).toHaveCount(0);
  await status(page).click();
  const log = page.locator('[data-slot="compile-log"]');
  await expect(log.getByRole('button', { name: /Undefined control sequence/ })).toContainText('main.tex, line 4');
  await expect(choicesNote(page)).toHaveCount(0);
  await expect(choicesButton(page)).toHaveAccessibleName('Compile options');

  await setChoice(page, 'Stop at the first error', true);
  await expect(choicesNote(page)).toContainText('Stops at the first error.');
  await expect(choicesButton(page)).toHaveAccessibleName('Compile options (changed)');
  await expectOutcome(page, 'latex-error');

  await replaceText(page, FIXED);
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Fixed text.');
  await replaceText(page, NEW_ERROR);
  await expectOutcome(page, 'latex-error');
  await expect(status(page)).toHaveAttribute('data-pdf-fresh', 'false');
  await expect(page.locator('[data-stale]')).toBeVisible();
  await expect(pdfPane(page)).toHaveAttribute('data-pdf', 'kept');
  await expect(page.locator('[data-slot="pdf-page"]').first()).toBeVisible();
  await expect(page.getByText('Showing the last PDF that compiled.')).toBeVisible();
  const kept = pdfText(await downloadPdf(page));
  expect(kept).toContain('Fixed text.');
  expect(kept).not.toContain('Kept out.');
  await status(page).click();
  await expect(log.getByRole('button', { name: /Undefined control sequence/ })).toContainText('main.tex, line 5');
  await page.screenshot({ path: testInfo.outputPath('kept-pdf.png') });

  const before = await finishedCompiles(page);
  await choicesNote(page).getByRole('button', { name: 'Turn off stopping at the first error', exact: true }).click();
  await expectCompiledAfter(page, before);
  await expect(choicesNote(page)).toHaveCount(0);
  await expectOutcome(page, 'latex-error');
  await expect(status(page)).toHaveAttribute('data-pdf-fresh', 'true');
  await expectPdfText(page, 'Kept out.');
  await expect(page.locator('[data-stale]')).toHaveCount(0);
});
