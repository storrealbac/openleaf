// e2e 24: a document TeX never ends on. Stop ends its compile: the PDF stays, the status says
// so, nothing compiles by itself, and the mended document compiles without a reload, the PDF
// still shown while the engine is loaded again. Leaving the project ends it too: the next
// project in the tab compiles.
import { expect, test } from '@playwright/test';
import { cursorBeforeEndDocument, createProject, downloadPdf, expectOutcome, expectPdfText, pdfText, replaceText, status } from './helpers';

const LOOP = String.raw`\documentclass{article}
\begin{document}
\def\a{\a}\a
\end{document}
`;
const MENDED = String.raw`\documentclass{article}
\begin{document}
Mended Mallards.
\end{document}
`;

test('Stop ends a compile that never ends', async ({ page }) => {
  await createProject(page, 'Stop test');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('\\section{Good Geese}\n');
  await expectPdfText(page, 'Good Geese');
  await expectOutcome(page, 'ok');
  const finished = await status(page).getAttribute('data-compiles');

  await replaceText(page, LOOP);
  const stop = page.getByRole('button', { name: 'Stop compiling' });
  await expect(stop).toBeVisible();
  await stop.focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveAttribute('data-status', 'stopped');
  await expect(status(page)).toHaveText('Compile stopped');
  await expect(stop).toHaveCount(0);
  // The focus goes on to Recompile.
  await expect(page.getByRole('button', { name: 'Recompile', exact: true })).toBeFocused();
  expect(pdfText(await downloadPdf(page))).toContain('Good Geese');
  expect(await status(page).getAttribute('data-compiles')).toBe(finished);

  // The next compile starts a fresh engine: the status says so, and the PDF stays meanwhile.
  const whileLoading = page.waitForFunction(
    () =>
      document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-status') === 'loading-engine'
        ? document.querySelector('[data-slot="pdf-pane"]')?.getAttribute('data-pdf')
        : null,
    null,
    { polling: 'raf', timeout: 30_000 },
  );
  await replaceText(page, MENDED);
  expect(await (await whileLoading).jsonValue()).toBe('pending');
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Mended Mallards');
});

test('leaving a project whose compile never ends lets the next project compile', async ({ page }) => {
  await createProject(page, 'Loops');
  await replaceText(page, LOOP);
  await expect(page.getByRole('button', { name: 'Stop compiling' })).toBeVisible();
  // Inside the app, not a page load: the tab keeps its one engine.
  await page.getByRole('link', { name: 'Back to projects' }).click();
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByLabel('Project name').fill('Fine');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.locator('[data-slot="workspace-panes"]')).toBeVisible();
  await expectOutcome(page, 'ok');
});
