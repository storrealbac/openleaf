// e2e 74: three tracked insertions in one file; Accept all asks first, saying how
// many, and then leaves the text as edited and no suggestion (none in the panel,
// none drawn in the editor, no count in the file tree).
import { expect, test } from '@playwright/test';
import { cursorAtEndOf } from './collab';
import { createProject, documentText, expectOutcome, replaceText } from './helpers';
import { changes, turnTrackingOn } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Gannets fish offshore.

Puffins nest in burrows.

Terns migrate far.
\end{document}
`;

test('accept all in a file with three suggestions leaves the text as edited and no suggestion', async ({ page }, testInfo) => {
  await createProject(page, 'Accept all');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  await turnTrackingOn(page);
  for (const [line, typed] of [
    ['Gannets fish offshore.', ' First.'],
    ['Puffins nest in burrows.', ' Second.'],
    ['Terns migrate far.', ' Third.'],
  ] as const) {
    await cursorAtEndOf(page, line);
    await page.keyboard.type(typed);
  }
  const panel = page.getByRole('region', { name: 'Review', exact: true });
  await expect(changes(panel, 'insert')).toHaveCount(3);
  const count = page.getByRole('navigation', { name: 'Project files' }).locator('button[title="main.tex"] [data-slot="review-count"]');
  await expect(count).toHaveAttribute('data-count', '3');

  await panel.getByRole('button', { name: 'Accept all', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Accept all 3 suggestions in main.tex?', exact: true });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('The text stays as it is now');
  await page.screenshot({ path: testInfo.outputPath('confirm.png') });
  await confirm.getByRole('button', { name: 'Accept all', exact: true }).click();
  await expect(confirm).toBeHidden();

  await expect(changes(panel)).toHaveCount(0);
  await expect(page.locator('.cm-review-insert')).toHaveCount(0);
  await expect(count).toHaveCount(0);
  const text = await documentText(page);
  expect(text).toContain('Gannets fish offshore. First.');
  expect(text).toContain('Puffins nest in burrows. Second.');
  expect(text).toContain('Terns migrate far. Third.');
  // Tracking is still on: accepting does not turn it off.
  await expect(panel.getByRole('switch', { name: 'Track changes', exact: true })).toBeChecked();
});
