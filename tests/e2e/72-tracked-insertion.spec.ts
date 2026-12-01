// e2e 72: with track changes on, typed text is a suggestion (underlined in the
// editor, an item in the panel), and it is already in the PDF: the text is always
// the real text. Rejecting it removes it from the editor and, after the compile
// that follows, from the PDF.
import { expect, test } from '@playwright/test';
import { createProject, documentText, expectOutcome, expectPdfText, replaceText } from './helpers';
import { cursorAtEndOf } from './collab';
import { changes, expectPdfLacks, trackingIndicator, turnTrackingOn } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Gannets fish offshore.

Puffins nest in burrows.
\end{document}
`;
const TYPED = ' Gannets plunge from height.';

test('a tracked insertion is in the PDF, and rejecting it takes it out of the text and the PDF', async ({ page }, testInfo) => {
  await createProject(page, 'Tracked insertion');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  await turnTrackingOn(page);
  await cursorAtEndOf(page, 'Gannets fish offshore.');
  await page.keyboard.type(TYPED);

  const panel = page.getByRole('region', { name: 'Review', exact: true });
  const insertion = changes(panel, 'insert');
  await expect(insertion).toHaveCount(1);
  await expect(insertion).toContainText(TYPED.trim());
  await expect(insertion.getByRole('button', { name: /^Insertion by Anonymous/ })).toBeVisible();
  await expect(page.locator('[data-editor-path]:not([hidden]) .cm-review-insert', { hasText: 'plunge' })).toHaveCount(1);
  await expect(trackingIndicator(page)).toBeVisible();
  // The text is the real text: the PDF has it before anyone accepts it.
  await expectPdfText(page, 'Gannets plunge from height');
  await page.screenshot({ path: testInfo.outputPath('suggestion.png') });

  await insertion.getByRole('button', { name: 'Reject insertion by Anonymous', exact: true }).click();
  await expect(changes(panel)).toHaveCount(0);
  await expect.poll(() => documentText(page)).not.toContain('plunge');
  expect(await documentText(page)).toContain('Gannets fish offshore.');
  await expect(page.locator('.cm-review-insert')).toHaveCount(0);
  await expectPdfLacks(page, 'plunge');
});
