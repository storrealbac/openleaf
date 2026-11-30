// e2e 81: "Show in PDF" from a source line scrolls the PDF to the page with that
// text and rings it there, and the focus stays in the editor. The button of the
// same name does it too. A line that set nothing (the preamble) gets a quiet note
// beside the editor, not an error.
import { expect, test } from '@playwright/test';
import { cursorAtEndOf } from './collab';
import { expectLocateReady, locateNotice, pressShowInPdf } from './compile-tools';
import { createProject, editor, expectOutcome, expectPdfText, replaceText } from './helpers';

// Short lines: the editor does not wrap them, so a click on the line and End land on it.
// The comment lines keep \documentclass more than three lines away from the first text:
// a line that set nothing answers with the nearest line after it that did, up to three on.
const MAIN = String.raw`\documentclass{article}
% Preamble one.
% Preamble two.
% Preamble three.
% Preamble four.
\begin{document}
Kittiwakes on page one.
\newpage
Guillemots on page two.
\newpage
Gannets dive on page three.
\end{document}
`;

test('Show in PDF scrolls to the page of the line and rings its text', async ({ page }, testInfo) => {
  await createProject(page, 'Show in PDF');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Gannets dive on page three.');
  await expectLocateReady(page);

  // From the keyboard, in the editor: page 3.
  await cursorAtEndOf(page, 'Gannets dive on page three.');
  await pressShowInPdf(page);
  const onPage3 = page.locator('[data-slot="pdf-page"][data-page="3"] [data-slot="pdf-highlight"]');
  await expect(onPage3).toBeVisible();
  await expect(onPage3).toBeInViewport();
  // Source to PDF leaves the focus where it was.
  await expect(editor(page)).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('source-to-pdf.png') });

  // The button above the editor, from page 1's line.
  await cursorAtEndOf(page, 'Kittiwakes on page one.');
  // By its slot: the project of this test is called "Show in PDF" too, and the project-name button carries that name.
  const showInPdf = page.locator('[data-slot="show-in-pdf"]');
  await expect(showInPdf).toHaveAccessibleName('Show in PDF');
  await showInPdf.click();
  const onPage1 = page.locator('[data-slot="pdf-page"][data-page="1"] [data-slot="pdf-highlight"]');
  await expect(onPage1).toBeVisible();
  await expect(onPage1).toBeInViewport();
  await expect(onPage3).toHaveCount(0);
  await expect(editor(page)).toBeFocused();

  // A line that sets nothing in the PDF: a quiet note, no highlight.
  await cursorAtEndOf(page, '\\documentclass{article}');
  await pressShowInPdf(page);
  await expect(locateNotice(page)).toHaveText('Nothing in the PDF comes from this line.');
  await expect(page.locator('[data-slot="pdf-highlight"]')).toHaveCount(0, { timeout: 10_000 });
});
