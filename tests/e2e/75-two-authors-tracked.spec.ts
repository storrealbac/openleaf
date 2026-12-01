// e2e 75: two accounts with edit access type with track changes on (Ada turns it
// on; Bob's workspace says so at once, the switch being the project's). Each
// insertion is a suggestion carrying its author's name; Ada accepts Bob's, and
// Bob sees his suggestion go while Ada's stays. Same set-up as e2e 41.
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { documentText } from './helpers';
import { startRelays, type Relays } from './relays';
import { changes, openReview, trackingIndicator, turnTrackingOn } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Gannets fish offshore.

Puffins nest in burrows.
\end{document}
`;
const BY_ADA = ' Typed by Ada.';
const BY_BOB = ' Typed by Bob.';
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

test('two people type with tracking on; each suggestion has its author; one accepts the other’s', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared gannets', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');

    await turnTrackingOn(ada.page);
    // The switch is the project's: Bob's workspace says it is on, with the control to turn it off.
    await expect(trackingIndicator(bob.page)).toBeVisible({ timeout: LIVE });
    await expect(trackingIndicator(bob.page).getByRole('button', { name: 'Turn off', exact: true })).toBeVisible();

    await cursorAtEndOf(ada.page, 'Gannets fish offshore.');
    await ada.page.keyboard.type(BY_ADA);
    await cursorAtEndOf(bob.page, 'Puffins nest in burrows.');
    await bob.page.keyboard.type(BY_BOB);

    const adaPanel = await openReview(ada.page);
    const bobPanel = await openReview(bob.page);
    for (const panel of [adaPanel, bobPanel]) {
      await expect(changes(panel, 'insert')).toHaveCount(2, { timeout: LIVE });
      await expect(changes(panel, 'insert').filter({ hasText: 'Typed by Ada.' }).getByRole('button', { name: /^Insertion by Ada Lovelace/ })).toBeVisible();
      await expect(changes(panel, 'insert').filter({ hasText: 'Typed by Bob.' }).getByRole('button', { name: /^Insertion by Bob Babbage/ })).toBeVisible();
    }
    await ada.page.screenshot({ path: testInfo.outputPath('two-authors.png') });

    await adaPanel.getByRole('button', { name: 'Accept insertion by Bob Babbage', exact: true }).click();
    for (const panel of [adaPanel, bobPanel]) {
      await expect(changes(panel, 'insert')).toHaveCount(1, { timeout: LIVE });
      await expect(changes(panel, 'insert').getByRole('button', { name: /^Insertion by Ada Lovelace/ })).toBeVisible();
    }
    // Accepting keeps the text: both edits are in both copies.
    for (const page of [ada.page, bob.page]) {
      await expect.poll(() => documentText(page), { timeout: LIVE }).toContain('Gannets fish offshore. Typed by Ada.');
      await expect.poll(() => documentText(page), { timeout: LIVE }).toContain('Puffins nest in burrows. Typed by Bob.');
    }
  } finally {
    await closeAll(bob, ada);
  }
});
