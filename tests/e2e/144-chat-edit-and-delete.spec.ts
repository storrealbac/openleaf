// e2e 144 (Review Focus 6): editing and deleting. Ada edits her own message (Bob
// sees the new text and "edited") and deletes another of hers after a confirmation
// that says it goes for everyone; Bob, another editor, has no edit on Ada's message
// but deletes it, after the same confirmation. Each deleted message is gone on both
// pages and not in the project file saved afterwards. The focus goes back to the
// text box after editing, after cancelling and after deleting. Same set-up as e2e 41.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { CHAT_LIVE, chatBin, chatInput, chatMessage, chatMessageById, expectChatFile, openChat, postMessage } from './chat';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Fulmars glide along the cliff tops.
\end{document}
`;
const TYPO = 'The fulmar counts are in tabel 3.';
const FIXED = 'The fulmar counts are in table 3.';
const SECOND = 'A second note from Ada, to be deleted.';
const FROM_BOB = 'Bob: I checked the counts.';

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

/** Deletes `message` through its delete button (named `name`), confirming in the dialog that says it goes for everyone. */
async function deleteWithConfirmation(page: Page, message: Locator, name: RegExp, body: string): Promise<void> {
  await message.getByRole('button', { name }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete this message?', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(body);
  await dialog.getByRole('button', { name: 'Delete message', exact: true }).click();
  await expect(dialog).toBeHidden();
}

test('an author edits and deletes their own message; another editor deletes it too; deleted messages leave the saved file', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared fulmars', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');

    const bobPane = await openChat(bob.page);
    const adaPane = await openChat(ada.page);
    await postMessage(ada.page, TYPO);
    await postMessage(ada.page, SECOND);
    await postMessage(bob.page, FROM_BOB);
    await expect(chatMessage(adaPane, FROM_BOB)).toBeVisible({ timeout: CHAT_LIVE });
    await expect(chatMessage(bobPane, SECOND)).toBeVisible({ timeout: CHAT_LIVE });

    // In the saved file before anything is deleted.
    await expectChatFile(request, file.id, SECOND, true);

    // Ada starts an edit and cancels it with Escape: nothing changes, the focus is back in the text box.
    // (Found by its id: while it is edited, its text is in the edit box, not drawn.)
    const typoId = await chatMessage(adaPane, TYPO).getAttribute('data-message-id');
    if (!typoId) throw new Error('no message id');
    const typo = chatMessageById(adaPane, typoId);
    await typo.getByRole('button', { name: /^Edit your message sent at / }).click();
    let box = typo.getByRole('textbox', { name: 'Your message', exact: true });
    await expect(box).toBeFocused();
    await box.press('Escape');
    await expect(box).toHaveCount(0);
    await expect(chatInput(adaPane)).toBeFocused();

    // She edits it for real: Enter saves; Bob sees the new text, marked edited.
    await typo.getByRole('button', { name: /^Edit your message sent at / }).click();
    box = typo.getByRole('textbox', { name: 'Your message', exact: true });
    await expect(box).toBeFocused();
    await box.fill(FIXED);
    await box.press('Enter');
    const fixed = chatMessage(adaPane, FIXED);
    await expect(fixed).toBeVisible();
    await expect(fixed).toHaveAttribute('data-message-id', typoId);
    await expect(fixed.locator('[data-slot="chat-edited"]')).toHaveText('(edited)');
    await expect(chatInput(adaPane)).toBeFocused();
    await expect(chatMessage(bobPane, FIXED)).toBeVisible({ timeout: CHAT_LIVE });
    await expect(chatMessage(bobPane, FIXED).locator('[data-slot="chat-edited"]')).toBeVisible();
    await expect(chatMessage(bobPane, TYPO)).toHaveCount(0);

    // Ada deletes her second message, after a confirmation; gone on both pages; the focus back in her text box.
    await deleteWithConfirmation(ada.page, chatMessage(adaPane, SECOND), /^Delete your message sent at /, 'Your message will be removed for everyone in this project.');
    await expect(chatMessage(adaPane, SECOND)).toHaveCount(0);
    await expect(chatInput(adaPane)).toBeFocused();
    await expect(chatMessage(bobPane, SECOND)).toHaveCount(0, { timeout: CHAT_LIVE });

    // Bob cannot edit Ada's message, but as an editor he can delete it, after the same confirmation.
    const adasOnBob = chatMessage(bobPane, FIXED);
    await expect(adasOnBob.getByRole('button', { name: /^Edit / })).toHaveCount(0);
    await deleteWithConfirmation(
      bob.page,
      adasOnBob,
      /^Delete the message by Ada Lovelace sent at /,
      'The message by Ada Lovelace will be removed for everyone in this project.',
    );
    await expect(chatMessage(bobPane, FIXED)).toHaveCount(0);
    await expect(chatMessage(adaPane, FIXED)).toHaveCount(0, { timeout: CHAT_LIVE });
    // Bob's own message stays.
    await expect(chatMessage(adaPane, FROM_BOB)).toBeVisible();

    // The file saved afterwards holds Bob's message and neither deleted one.
    await expectChatFile(request, file.id, SECOND, false);
    await expectChatFile(request, file.id, FIXED, false);
    const saved = await chatBin(request, file.id);
    expect(saved?.includes(Buffer.from(FROM_BOB, 'utf8'))).toBe(true);
    expect(saved?.includes(Buffer.from(TYPO, 'utf8'))).toBe(false);
    await ada.page.screenshot({ path: testInfo.outputPath('after-deletes.png') });
  } finally {
    await closeAll(bob, ada);
  }
});
