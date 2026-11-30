// e2e 71: Ada comments on her shared project; Bob, a second account with edit
// access, sees the thread appear live in his panel and replies; Ada sees the reply,
// announced politely. Same set-up as e2e 41 (Drive simulator, two relays).
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { startRelays, type Relays } from './relays';
import { commentOn, openReview, replyTo, thread } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Shearwaters return to their burrows at night.
\end{document}
`;
const COMMENT = 'Which shearwaters? Manx?';
const REPLY = 'Manx, on Skomer.';
/** A live update arrives within 2 s; a panel reads changes on its next frame. */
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

test('a second account sees a comment live and replies; the first sees the reply', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared shearwaters', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');

    // Bob has his panel open before Ada writes.
    const bobPanel = await openReview(bob.page);
    await expect(bobPanel.locator('[data-slot="review-empty"]')).toBeVisible();

    const adaItem = await commentOn(ada.page, 'Shearwaters return', COMMENT);
    await expect(adaItem.getByRole('button', { name: /^Comment by Ada Lovelace/ })).toBeVisible();

    const bobItem = thread(bobPanel, COMMENT);
    await expect(bobItem).toBeVisible({ timeout: LIVE });
    await expect(bobItem).toContainText('On “Shearwaters return”');
    await expect(bobItem.getByRole('button', { name: /^Comment by Ada Lovelace/ })).toBeVisible();
    // Not his message: nothing to edit or delete on it.
    await expect(bobItem.getByRole('button', { name: 'Edit your message', exact: true })).toHaveCount(0);
    // The new comment from Ada is announced to Bob, politely.
    await expect(bobPanel.locator('[data-slot="review-announce"]')).toHaveText(`Ada Lovelace commented: ${COMMENT}`);

    await replyTo(bobItem, 'Ada Lovelace', REPLY);
    const reply = adaItem.locator('[data-slot="review-message"]', { hasText: REPLY });
    await expect(reply).toBeVisible({ timeout: LIVE });
    await expect(reply).toContainText('Bob Babbage');
    await expect(ada.page.locator('[data-slot="review-announce"]')).toHaveText(`Bob Babbage replied: ${REPLY}`);
    await ada.page.screenshot({ path: testInfo.outputPath('ada-sees-reply.png') });
  } finally {
    await closeAll(bob, ada);
  }
});
