import { expect, test } from '@playwright/test';
import { CHAT_LIVE, chatButton, chatGroupOf, chatLog, chatMessage, expectChatFile, openChat, postMessage } from './chat';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { saveStatus, simReset } from './drive';
import { expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Puffins nest in burrows on grassy cliffs.
\end{document}
`;
const MESSAGE = 'Shall we add the Skomer counts to the puffin section?';

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a chat message reaches a second account at once, is saved, and is there after both reload', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared puffins', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');

    const bobPane = await openChat(bob.page);
    await expect(chatLog(bobPane)).toBeVisible();
    await expect(bobPane.locator('[data-slot="chat-empty"]')).toBeVisible();
    await expect(bobPane).toHaveAttribute('data-connection', 'live');

    const adaPane = await openChat(ada.page);
    await expect(adaPane.getByRole('textbox', { name: 'Message to everyone in the project', exact: true })).toBeFocused();
    await postMessage(ada.page, MESSAGE);
    await expect(adaPane.locator('[data-slot="chat-announce"]')).toHaveText('');
    await expect(chatGroupOf(adaPane, MESSAGE).locator('[data-slot="chat-author"]')).toHaveText('Ada Lovelace');

    await expect(chatMessage(bobPane, MESSAGE)).toBeVisible({ timeout: CHAT_LIVE });
    await expect(chatGroupOf(bobPane, MESSAGE).locator('[data-slot="chat-author"]')).toHaveText('Ada Lovelace');
    await expect(bobPane.locator('[data-slot="chat-announce"]')).toHaveText(`Ada Lovelace wrote: ${MESSAGE}`);
    const bobsCopy = chatMessage(bobPane, MESSAGE);
    await expect(bobsCopy.getByRole('button', { name: /^Edit your message/ })).toHaveCount(0);
    await expect(bobsCopy.getByRole('button', { name: /^Delete the message by Ada Lovelace sent at / })).toHaveCount(1);
    await expect(chatButton(bob.page)).toHaveAttribute('data-unread', '0');

    await expectChatFile(request, file.id, MESSAGE, true);
    await ada.page.screenshot({ path: testInfo.outputPath('ada-posted.png') });
    await bob.page.screenshot({ path: testInfo.outputPath('bob-received.png') });

    for (const p of [ada, bob]) {
      await expect(saveStatus(p.page)).toHaveAttribute('data-status', 'saved');
      await p.page.reload();
      await expectOutcome(p.page, 'ok');
      const pane = await openChat(p.page);
      await expect(chatMessage(pane, MESSAGE)).toBeVisible();
      await expect(chatGroupOf(pane, MESSAGE).locator('[data-slot="chat-author"]')).toHaveText('Ada Lovelace');
    }
  } finally {
    await closeAll(bob, ada);
  }
});
