// e2e 73: with track changes on, deleted text leaves the file (and the PDF) and is
// shown struck through where it was, and as a suggestion in the panel. Rejecting
// the deletion puts the text back, in the editor and in the PDF.
import { expect, test } from '@playwright/test';
import { createProject, documentText, expectOutcome, expectPdfText, replaceText } from './helpers';
import { changes, expectPdfLacks, selectPhrase, turnTrackingOn } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Puffins nest in burrows on the high cliffs.

Terns migrate far.
\end{document}
`;
const REMOVED = ' on the high cliffs';

test('a tracked deletion is struck through, gone from the PDF, and back after rejecting it', async ({ page }, testInfo) => {
  await createProject(page, 'Tracked deletion');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'high cliffs');

  await turnTrackingOn(page);
  await selectPhrase(page, REMOVED);
  await page.keyboard.press('Backspace');

  // Out of the file, shown struck through where it was.
  await expect.poll(() => documentText(page)).toContain('Puffins nest in burrows.');
  const widget = page.locator('[data-editor-path]:not([hidden]) .cm-review-deletion');
  await expect(widget).toHaveCount(1);
  await expect(widget).toContainText('on the high cliffs');
  // One suggestion, with the whole removed text.
  const panel = page.getByRole('region', { name: 'Review', exact: true });
  const deletion = changes(panel, 'delete');
  await expect(deletion).toHaveCount(1);
  await expect(deletion.locator('del')).toHaveText(REMOVED.trim());
  await expectPdfLacks(page, 'high cliffs');
  await page.screenshot({ path: testInfo.outputPath('deletion.png') });

  await deletion.getByRole('button', { name: 'Reject deletion by Anonymous', exact: true }).click();
  await expect(changes(panel)).toHaveCount(0);
  await expect(widget).toHaveCount(0);
  await expect.poll(() => documentText(page)).toContain('Puffins nest in burrows on the high cliffs.');
  await expectPdfText(page, 'high cliffs');
});
