// e2e 17: a LaTeX error with no line number (a missing package gives none) is listed
// in the log panel with its file only; clicking it does not jump anywhere or throw.
import { expect, test } from '@playwright/test';
import { pageErrors } from './actions';
import { createProject, expectOutcome, replaceText, status } from './helpers';

const DOC = String.raw`\documentclass{article}
\usepackage{nosuchpackage}
\begin{document}
Missing package.
\end{document}
`;

test('a missing package is listed without a line, and clicking it is harmless', async ({ page }, testInfo) => {
  const errors = pageErrors(page);
  await createProject(page, 'Missing package');
  await replaceText(page, DOC);
  await expectOutcome(page, 'latex-error');

  await status(page).click();
  const log = page.locator('[data-slot="compile-log"]');
  const item = log.getByRole('listitem').filter({ hasText: "File `nosuchpackage.sty' not found." });
  await expect(item).toBeVisible();
  // The location is the file only: no line.
  await expect(item).toContainText('main.tex');
  await expect(item).not.toContainText('line');
  // It is not offered as a link to a line.
  await expect(item.getByRole('button')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('missing-package.png') });

  // Put the cursor on line 4, click the entry: the cursor stays, nothing throws.
  await page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: 'Missing package.' }).click();
  const active = page.locator('[data-editor-path]:not([hidden]) .cm-activeLine');
  await expect(active).toHaveText('Missing package.');
  await item.click();
  await expect(active).toHaveText('Missing package.');
  await expect(item).toBeVisible();
  expect(errors).toEqual([]);
});
