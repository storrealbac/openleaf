import { expect, test } from '@playwright/test';
import { ADA, CY, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { startRelays, type Relays } from './relays';
import { changes, commentOn, openReview, selectPhrase, thread, trackingIndicator, turnTrackingOn } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Cormorants dry their wings.
\end{document}
`;
const COMMENT = 'Why do they dry them?';
const LIVE = 5_000;

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a viewer sees comments and suggestions and has no control to change them', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let cy: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared cormorants', MAIN);
    cy = await browse(browser, testInfo, CY, relays);
    await shareAndJoin(ada, cy, file, 'viewer');

    await commentOn(ada.page, 'Cormorants dry', COMMENT);
    await turnTrackingOn(ada.page);
    await cursorAtEndOf(ada.page, 'their wings.');
    await ada.page.keyboard.type(' Typed by Ada.');

    const { page } = cy;
    await expect(trackingIndicator(page)).toBeVisible({ timeout: LIVE });
    await expect(trackingIndicator(page).getByRole('button')).toHaveCount(0);
    const count = page.getByRole('navigation', { name: 'Project files' }).locator('button[title="main.tex"] [data-slot="review-count"]');
    await expect(count).toHaveAttribute('data-count', '2', { timeout: LIVE });

    const panel = await openReview(page);
    await expect(thread(panel, COMMENT)).toBeVisible();
    await expect(changes(panel, 'insert')).toContainText('Typed by Ada.');
    await expect(panel.locator('[data-slot="review-read-only"]')).toContainText('Only the owner and the editors of this project can comment, reply, accept or reject.');
    await expect(panel.locator('[data-slot="review-tracking"]')).toHaveText('Track changes is on for this project.');
    await expect(panel.getByRole('switch')).toHaveCount(0);
    for (const name of [
      'Reply to the comment by Ada Lovelace',
      'Resolve the comment by Ada Lovelace',
      'Delete the comment thread by Ada Lovelace',
      'Edit your message',
      'Accept insertion by Ada Lovelace',
      'Reject insertion by Ada Lovelace',
      'Accept all',
      'Reject all',
    ]) {
      await expect(panel.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    await selectPhrase(page, 'their wings');
    await expect(page.getByRole('button', { name: 'Comment on the selection', exact: true })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('viewer-review.png') });
  } finally {
    await closeAll(cy, ada);
  }
});
