// e2e 77: deleting all the text a comment is on (track changes off) leaves the
// thread, in its own section, marked as on deleted text, with the quote of what it
// was on; it is no longer drawn in the editor.
import { expect, test } from '@playwright/test';
import { cursorAtEndOf } from './collab';
import { createProject, documentText, expectOutcome, replaceText } from './helpers';
import { commentOn, openItems, reviewPanel } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Herons wade in shallow water.

Egrets follow cattle.
\end{document}
`;
const COMMENT = 'How shallow?';

test('deleting the commented text leaves the thread, detached, with its quote', async ({ page }, testInfo) => {
  await createProject(page, 'Detached thread');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  await commentOn(page, 'shallow water', COMMENT);
  await expect(page.locator('[data-editor-path]:not([hidden]) [data-review-ids]')).not.toHaveCount(0);

  // The whole line, commented text and all, goes.
  await cursorAtEndOf(page, 'Herons wade in shallow water.');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Backspace');
  await expect.poll(() => documentText(page)).not.toContain('Herons');

  const panel = reviewPanel(page);
  await expect(openItems(panel)).toHaveCount(0);
  const detached = panel.locator('[data-slot="review-detached"] [data-slot="review-thread"]');
  await expect(detached).toHaveCount(1);
  await expect(detached).toHaveAttribute('data-detached', 'true');
  await expect(detached).toContainText('Text deleted');
  await expect(detached).toContainText('On “shallow water”');
  await expect(detached).toContainText(COMMENT);
  await expect(panel.getByRole('heading', { name: 'On deleted text', exact: true })).toBeVisible();
  // Nothing of it is drawn in the editor any more.
  await expect(page.locator('[data-editor-path]:not([hidden]) [data-review-ids]')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('detached.png') });
});
