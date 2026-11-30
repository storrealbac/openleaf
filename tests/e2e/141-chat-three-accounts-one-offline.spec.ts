// e2e 141 (Review Focus 1): three editors in one room. Cy goes offline and writes a
// message, which his pane keeps and says will be sent; Ada and Bob post at the same
// moment; Cy comes back. All three end with the same messages in the same order,
// none lost, none twice. Same set-up as e2e 48 (offline) and 50 (a third account).
import { expect, test } from '@playwright/test';
import { CHAT_LIVE, chatMessage, messageTexts, openChat, postMessage, setOffline, thirdJoins } from './chat';
import { ADA, BOB, CY, adaOpensSharedProject, browse, closeAll, collabState, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Gannets plunge from thirty metres.
\end{document}
`;
const FROM_CY = 'Cy, written on the ferry with no signal.';
const FROM_ADA = 'Ada: the dive depth is in table 2.';
const FROM_BOB = 'Bob: I will redo figure 1 tonight.';
/** Back from offline: the room is joined again and the state vectors compared. */
const HEAL_TIMEOUT = 60_000;

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('two post at once while a third is offline; all three end with the same messages', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  let cy: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared gannets', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    cy = await browse(browser, testInfo, CY, relays);
    await thirdJoins(ada, bob, cy, file, 'editor');

    const panes = { ada: await openChat(ada.page), bob: await openChat(bob.page), cy: await openChat(cy.page) };

    // Cy loses the network: his pane says that what he writes is kept and sent later.
    await setOffline(cy, true);
    await expect(panes.cy).toHaveAttribute('data-connection', 'waiting', { timeout: HEAL_TIMEOUT });
    await expect(panes.cy.locator('[data-slot="chat-connection-note"]')).toContainText('Messages you send are kept and sent when the connection is back.');
    await postMessage(cy.page, FROM_CY);
    await cy.page.screenshot({ path: testInfo.outputPath('cy-offline.png') });

    // Ada and Bob post at the same moment.
    const [adaPage, bobPage] = [ada.page, bob.page];
    await Promise.all([postMessage(adaPage, FROM_ADA), postMessage(bobPage, FROM_BOB)]);
    await expect(chatMessage(panes.ada, FROM_BOB)).toBeVisible({ timeout: CHAT_LIVE });
    await expect(chatMessage(panes.bob, FROM_ADA)).toBeVisible({ timeout: CHAT_LIVE });
    // Cy's message is not there yet: he is offline.
    await expect(chatMessage(panes.ada, FROM_CY)).toHaveCount(0);

    // Cy comes back: the room brings them together.
    await setOffline(cy, false);
    await expect(collabState(cy.page)).toHaveAttribute('data-status', 'live', { timeout: HEAL_TIMEOUT });
    await expect(panes.cy).toHaveAttribute('data-connection', 'live');
    for (const pane of [panes.ada, panes.bob, panes.cy]) {
      for (const text of [FROM_CY, FROM_ADA, FROM_BOB]) await expect(chatMessage(pane, text)).toHaveCount(1, { timeout: HEAL_TIMEOUT });
    }
    // The same list, in the same order, on all three.
    const lists = await Promise.all([messageTexts(panes.ada), messageTexts(panes.bob), messageTexts(panes.cy)]);
    expect(lists[0]).toHaveLength(3);
    expect(lists[1]).toEqual(lists[0]);
    expect(lists[2]).toEqual(lists[0]);
    expect([...(lists[0] ?? [])].sort()).toEqual([FROM_ADA, FROM_BOB, FROM_CY].sort());
    await ada.page.screenshot({ path: testInfo.outputPath('ada-after.png') });
  } finally {
    await cy?.context.setOffline(false).catch(() => {});
    await closeAll(cy, bob, ada);
  }
});
