// e2e 112: "Add to my words" clears the mark at once and lists the word under "My words";
// Bob, a second account in the same shared project, still sees the mark (the words belong to
// Ada's browser, not to the project); after a reload Ada's word is still hers and still
// unmarked, while a word she did not add is marked again.
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { closeEditorSettings, openEditorSettings } from './editor-aids';
import { expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';
import { expectMarked, markedWords, misspelling, openSpellingMenu } from './spelling';

const MAIN = String.raw`\documentclass{article}
\begin{document}
The bilbies of Kwongan dig at night.

They recieve visitors rarely.
\end{document}
`;

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('my words are mine: the mark goes here, stays for Bob, and the word survives a reload', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared bilbies words', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    const { page } = ada;

    // Both see the place name and the misspelling marked.
    await expectMarked(page, 'Kwongan');
    await expectMarked(page, 'recieve');
    await expectMarked(bob.page, 'Kwongan');

    // Ada adds the place name to her words: its mark goes at once.
    const menu = await openSpellingMenu(page, 'Kwongan');
    await menu.getByRole('menuitem', { name: 'Add to my words', exact: true }).click();
    await expect(misspelling(page, 'Kwongan')).toHaveCount(0);
    await expect(misspelling(page, 'recieve')).toHaveCount(1);
    const dialog = await openEditorSettings(page);
    const myWords = dialog.locator('[data-slot="my-words-list"]');
    await expect(myWords.locator('li')).toHaveCount(1);
    await expect(myWords.locator('li[data-word="Kwongan"]')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Remove “Kwongan” from my words', exact: true })).toBeVisible();
    await closeEditorSettings(page);
    await page.screenshot({ path: testInfo.outputPath('ada-learned.png') });

    // Bob's words are his own: the mark stays in his editor, and his list is empty.
    // Ada's cursor is inside the word (she opened its menu), and Bob's editor draws her caret there.
    const bobsPage = bob.page;
    await expect.poll(() => markedWords(bobsPage)).toContain('Kwongan');
    const bobs = await openEditorSettings(bob.page);
    await expect(bobs.locator('[data-slot="my-words-empty"]')).toBeVisible();
    await closeEditorSettings(bob.page);

    // A reload keeps Ada's word: it is in this browser. Last, because a reload signs the account out.
    await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
    await page.reload();
    await expectOutcome(page, 'ok');
    // The check has run again once the word she did not add is marked.
    await expectMarked(page, 'recieve');
    await expect(misspelling(page, 'Kwongan')).toHaveCount(0);
    const again = await openEditorSettings(page);
    await expect(again.locator('[data-slot="my-words-list"] li[data-word="Kwongan"]')).toBeVisible();
    await closeEditorSettings(page);
  } finally {
    await closeAll(bob, ada);
  }
});
