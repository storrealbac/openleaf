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

    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    await expectOutcome(bob.page, 'ok');
    await expect(choicesNote(bob.page)).toHaveCount(0);
    await expect(choicesButton(bob.page)).toHaveAccessibleName('Compile options');
    expect(await readChoices(bob.page)).toEqual({ stop: false, draft: false });

    await setChoice(bob.page, 'Draft mode', true);
    await setChoice(ada.page, 'Draft mode', false);
    await cursorAtEndOf(bob.page, 'Skuas chase the terns.');
    await bob.page.keyboard.type(' Typed by Bob.');
    await expect(editor(ada.page)).toContainText('Typed by Bob.', { timeout: LIVE_TIMEOUT });
    expect(await readChoices(ada.page)).toEqual({ stop: true, draft: false });
    expect(await readChoices(bob.page)).toEqual({ stop: false, draft: true });
    await expect(choicesNote(bob.page)).toContainText('Draft: images are left out.');
    await expect(choicesNote(ada.page)).not.toContainText('Draft');
    await bob.page.screenshot({ path: testInfo.outputPath('bob.png') });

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
