// e2e 78: undo of a tracked insertion removes its text and its suggestion: a tracked
// edit and its record are one undo step.
import { expect, test } from '@playwright/test';
import { cursorAtEndOf } from './collab';
import { createProject, documentText, expectOutcome, replaceText } from './helpers';
import { changes, turnTrackingOn } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Kittiwakes nest on ledges.
\end{document}
`;

test('undo of a tracked insertion removes the suggestion', async ({ page }, testInfo) => {
  await createProject(page, 'Undo tracked');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  await turnTrackingOn(page);
  await cursorAtEndOf(page, 'Kittiwakes nest on ledges.');
  await page.keyboard.type(' Undone soon.');
  const panel = page.getByRole('region', { name: 'Review', exact: true });
  await expect(changes(panel, 'insert')).toHaveCount(1);
  await expect(changes(panel, 'insert')).toContainText('Undone soon.');

  // Typing may be grouped into more than one undo step: undo until the typed text is gone, and no further.
  for (let i = 0; i < 20 && (await documentText(page)).includes('Undone'); i++) {
    await page.keyboard.press('ControlOrMeta+z');
  }
  expect(await documentText(page)).toContain('Kittiwakes nest on ledges.');
  expect(await documentText(page)).not.toContain('Undone');
  await expect(changes(panel)).toHaveCount(0);
  await expect(page.locator('.cm-review-insert')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('undone.png') });
});
