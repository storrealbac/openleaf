// e2e 17: a missing package. TeX stops for good at it, so the last good PDF stays, and the
// error is listed in the log panel with the line TeX had reached: the one after the
// \usepackage, because TeX reads on looking for more of the command before it gives up.
// Clicking the entry goes to that line, and nothing throws.
//
// Before the log parser looked past TeX's "Emergency stop" line this error had no line at
// all. No test draws a log entry without a line any more (a component story did until
// Storybook was removed).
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

  // Put the cursor on line 4, click the entry: the cursor goes to line 3, nothing throws.
  await page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: 'Missing package.' }).click();
  const active = page.locator('[data-editor-path]:not([hidden]) .cm-activeLine');
  await expect(active).toHaveText('Missing package.');
  await item.getByRole('button').click();
  await expect(active).toHaveText('\\begin{document}');
  await expect(item).toBeVisible();
  expect(errors).toEqual([]);
});
