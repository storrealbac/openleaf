import { expect, test, type Page } from '@playwright/test';
import { CHAT_LIVE, chatButton, chatMessage, closeChat, openChat, postMessage, setPageHidden } from './chat';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { saveStatus, simReset } from './drive';
import { expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Razorbills raise one chick a year.
\end{document}
`;
const PROJECT = 'Shared razorbills';
const TITLE = `${PROJECT} · Openleaf`;

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

async function expectUnread(page: Page, count: number, timeout = CHAT_LIVE): Promise<void> {
  const button = chatButton(page);
  await expect(button).toHaveAttribute('data-unread', String(count), { timeout });
  if (count === 0) {
    await expect(button).toHaveAccessibleName('Chat');
    await expect(button.locator('[data-slot="chat-unread"]')).toHaveCount(0);
    await expect(page).toHaveTitle(TITLE);
  } else {
    await expect(button).toHaveAccessibleName(count === 1 ? 'Chat, 1 unread message' : `Chat, ${count} unread messages`);
    await expect(button.locator('[data-slot="chat-unread"]')).toHaveText(String(count));
    await expect(page).toHaveTitle(`(${count}) ${TITLE}`);
  }
}

test('unread messages raise the count and the title while the pane is closed or the page hidden; reading clears both', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, PROJECT, MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    await expectUnread(bob.page, 0);

    await postMessage(ada.page, 'Ada: first note on the chicks.');
    await expectUnread(bob.page, 1);
    await postMessage(ada.page, 'Ada: second note on the chicks.');
    await expectUnread(bob.page, 2);
    await expectUnread(ada.page, 0, 1_000);
    await bob.page.screenshot({ path: testInfo.outputPath('bob-two-unread.png') });

    const bobPane = await openChat(bob.page);
    await expect(chatMessage(bobPane, 'Ada: second note on the chicks.')).toBeVisible();
    await expectUnread(bob.page, 0);

    await postMessage(bob.page, 'Bob: thanks, reading now.');
    await expect(chatMessage(await openChat(ada.page), 'Bob: thanks, reading now.')).toBeVisible({ timeout: CHAT_LIVE });
    await expectUnread(ada.page, 0);
    await expectUnread(bob.page, 0);
    await closeChat(ada.page);

    await setPageHidden(bob.page, true);
    await postMessage(ada.page, 'Ada: a third note, while Bob looks away.');
    await expect(chatMessage(bobPane, 'Ada: a third note, while Bob looks away.')).toBeVisible({ timeout: CHAT_LIVE });
    await expectUnread(bob.page, 1);
    await setPageHidden(bob.page, false);
    await expectUnread(bob.page, 0);

    await expect(saveStatus(bob.page)).toHaveAttribute('data-status', 'saved');
    await bob.page.reload();
    await expectOutcome(bob.page, 'ok');
    await bob.page.waitForTimeout(2_000);
    await expectUnread(bob.page, 0);
  } finally {
    await closeAll(bob, ada);
  }
});
