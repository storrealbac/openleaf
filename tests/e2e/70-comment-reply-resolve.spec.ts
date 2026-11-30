// e2e 70: a comment on a selection, a reply, resolve and reopen; the thread, its
// reply and its state are there after a reload. Signed out, so the author is the
// translated word for a signed-out author ("Anonymous").
import { expect, test } from '@playwright/test';
import { createProject, expectOutcome, replaceText } from './helpers';
import { commentOn, expectSaved, openItems, openReview, replyTo, reviewPanel, thread } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Gannets dive for fish.

Puffins nest in burrows on the cliffs.
\end{document}
`;
const COMMENT = 'Where exactly do they nest?';
const REPLY = 'On Skomer, mostly.';

test('a comment, a reply, resolve and reopen, all kept through a reload', async ({ page }, testInfo) => {
  await createProject(page, 'Review comments');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  const item = await commentOn(page, 'Puffins nest', COMMENT);
  await expect(item.getByRole('button', { name: /^Comment by Anonymous/ })).toBeVisible();
  // The file tree counts the open thread.
  await expect(page.getByRole('navigation', { name: 'Project files' }).locator('button[title="main.tex"] [data-slot="review-count"]')).toHaveAttribute('data-count', '1');

  await replyTo(item, 'Anonymous', REPLY);
  await expect(item.locator('[data-slot="review-message"]')).toHaveCount(2);

  // Resolved: out of the open list, into its own section (folded), back with Reopen.
  await item.getByRole('button', { name: 'Resolve the comment by Anonymous', exact: true }).click();
  const panel = reviewPanel(page);
  await expect(openItems(panel)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Show resolved comments (1)', exact: true }).click();
  const resolved = panel.getByRole('list', { name: 'Resolved', exact: true }).locator('[data-slot="review-thread"]');
  await expect(resolved).toHaveAttribute('data-resolved', 'true');
  await expect(resolved).toContainText(REPLY);
  await resolved.getByRole('button', { name: 'Reopen the comment by Anonymous', exact: true }).click();
  await expect(openItems(panel)).toHaveCount(1);
  await expect(thread(panel, COMMENT)).toHaveAttribute('data-resolved', 'false');
  await expectSaved(page);
  await page.screenshot({ path: testInfo.outputPath('thread.png') });

  await page.reload();
  await expectOutcome(page, 'ok');
  let again = await openReview(page);
  await expect(thread(again, COMMENT)).toHaveAttribute('data-resolved', 'false');
  await expect(thread(again, COMMENT).locator('[data-slot="review-message"]')).toHaveCount(2);
  await expect(thread(again, COMMENT)).toContainText(REPLY);
  await expect(thread(again, COMMENT)).toContainText('On “Puffins nest”');

  // Resolved, then reloaded: still resolved.
  await thread(again, COMMENT).getByRole('button', { name: 'Resolve the comment by Anonymous', exact: true }).click();
  await expect(openItems(again)).toHaveCount(0);
  await expectSaved(page);
  await page.reload();
  await expectOutcome(page, 'ok');
  again = await openReview(page);
  await expect(openItems(again)).toHaveCount(0);
  await expect(again.getByRole('button', { name: 'Show resolved comments (1)', exact: true })).toBeVisible();
});
