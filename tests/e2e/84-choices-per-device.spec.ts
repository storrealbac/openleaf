// e2e 84: the compile choices belong to this device and this project. Ada turns on
// draft mode and "stop at the first error"; they survive a reload. Bob, a second
// account in the same shared project, has neither, and the one he turns on does
// not reach Ada, though their edits do.
import { expect, test } from '@playwright/test';
import { ADA, BOB, LIVE_TIMEOUT, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { choicesButton, choicesNote, readChoices, setChoice } from './compile-tools';
import { simReset } from './drive';
import { editor, expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Skuas chase the terns.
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

test('compile choices survive a reload and stay on this device', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared skuas', MAIN);
    await expectOutcome(ada.page, 'ok');
    await setChoice(ada.page, 'Draft mode', true);
    await setChoice(ada.page, 'Stop at the first error', true);
    await expect(choicesNote(ada.page)).toContainText('Draft: images are left out.');
    await expect(choicesNote(ada.page)).toContainText('Stops at the first error.');

    // Bob joins the same project as an editor: his compile has neither.
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    await expectOutcome(bob.page, 'ok');
    await expect(choicesNote(bob.page)).toHaveCount(0);
    await expect(choicesButton(bob.page)).toHaveAccessibleName('Compile options');
    expect(await readChoices(bob.page)).toEqual({ stop: false, draft: false });

    // Bob turns draft mode on, and Ada turns it off: each keeps their own.
    await setChoice(bob.page, 'Draft mode', true);
    await setChoice(ada.page, 'Draft mode', false);
    // An edit of Bob's reaches Ada, so anything shared Bob sent before it has arrived too.
    await cursorAtEndOf(bob.page, 'Skuas chase the terns.');
    await bob.page.keyboard.type(' Typed by Bob.');
    await expect(editor(ada.page)).toContainText('Typed by Bob.', { timeout: LIVE_TIMEOUT });
    expect(await readChoices(ada.page)).toEqual({ stop: true, draft: false });
    expect(await readChoices(bob.page)).toEqual({ stop: false, draft: true });
    await expect(choicesNote(bob.page)).toContainText('Draft: images are left out.');
    await expect(choicesNote(ada.page)).not.toContainText('Draft');
    await bob.page.screenshot({ path: testInfo.outputPath('bob.png') });

    // A reload reads Ada's choices from this browser's copy of the project (saved there at once).
    // Last, because a reload signs the account out and sharing needs it signed in.
    await expect(ada.page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
    await ada.page.reload();
    await expectOutcome(ada.page, 'ok');
    await expect(choicesNote(ada.page)).toContainText('Stops at the first error.');
    await expect(choicesNote(ada.page)).not.toContainText('Draft');
    expect(await readChoices(ada.page)).toEqual({ stop: true, draft: false });
  } finally {
    await closeAll(bob, ada);
  }
});
