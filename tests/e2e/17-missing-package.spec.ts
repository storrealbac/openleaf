import { expect, test } from '@playwright/test';
import { pageErrors } from './actions';
import { createProject, expectOutcome, replaceText, status } from './helpers';

const DOC = String.raw`\documentclass{article}
\usepackage{nosuchpackage}
\begin{document}
Missing package.
\end{document}
`;

test('a missing package is listed at the line TeX stopped on, and clicking it goes there', async ({ page }, testInfo) => {
  const errors = pageErrors(page);
  await createProject(page, 'Missing package');
  await replaceText(page, DOC);
  await expectOutcome(page, 'latex-error');

  await status(page).click();
  const log = page.locator('[data-slot="compile-log"]');
  const item = log.getByRole('listitem').filter({ hasText: "File `nosuchpackage.sty' not found." });
  await expect(item).toBeVisible();
  await expect(item).toContainText('main.tex, line 3');
  await page.screenshot({ path: testInfo.outputPath('missing-package.png') });

  await page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: 'Missing package.' }).click();
  const active = page.locator('[data-editor-path]:not([hidden]) .cm-activeLine');
  await expect(active).toHaveText('Missing package.');
  await item.getByRole('button').click();
  await expect(active).toHaveText('\\begin{document}');
  await expect(item).toBeVisible();
  expect(errors).toEqual([]);
});
