// e2e 45: with two editors typing in the room, only one of them uploads the
// content to Drive (the saver); the other stands by and records the saver's saves.
// Each page's requests to the simulator are counted, which tells the accounts apart
// (the simulator's own request log does not record the account).
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, collabState, countContentUploads, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { SYNC_TIMEOUT, expectSync, simReset } from './drive';
import { editor } from './helpers';
import { startRelays, type Relays } from './relays';
import { projectFile } from './room';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Kittiwakes nest on cliffs.

Guillemots crowd the ledges.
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

test('two editors type; the Drive file gets content uploads from one account only', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const adaUploads = countContentUploads(ada.page);
    const file = await adaOpensSharedProject(ada, request, 'Shared kittiwakes', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    const bobUploads = countContentUploads(bob.page);
    await shareAndJoin(ada, bob, file, 'editor');

    // Settled: Bob's key is listed (his registering upload is done), both are in step with Drive, one of them saves.
    await expectSync(ada.page, 'synced');
    await expectSync(bob.page, 'synced');
    await expect(collabState(ada.page)).toHaveAttribute('data-saver', /^(me|peer)$/);
    const adaSaves = (await collabState(ada.page).getAttribute('data-saver')) === 'me';
    await expect(collabState(bob.page)).toHaveAttribute('data-saver', adaSaves ? 'peer' : 'me');
    adaUploads.reset();
    bobUploads.reset();

    for (let round = 1; round <= 3; round++) {
      await cursorAtEndOf(ada.page, 'Kittiwakes nest');
      await ada.page.keyboard.type(` Ada ${round}.`);
      await cursorAtEndOf(bob.page, 'Guillemots crowd');
      await bob.page.keyboard.type(` Bob ${round}.`);
      await expect(editor(ada.page)).toContainText(`Bob ${round}.`);
      await expect(editor(bob.page)).toContainText(`Ada ${round}.`);
    }

    // Drive ends up with everything both typed.
    await expect
      .poll(async () => (await projectFile(request, file.id)).get('main.tex')?.toString('utf8') ?? '', { timeout: SYNC_TIMEOUT })
      .toMatch(/Ada 3\.[\s\S]*Bob 3\./);
    await expectSync(ada.page, 'synced');
    await expectSync(bob.page, 'synced');

    const saver = adaSaves ? adaUploads : bobUploads;
    const standby = adaSaves ? bobUploads : adaUploads;
    expect(saver.count()).toBeGreaterThan(0);
    expect(standby.count()).toBe(0);
  } finally {
    await closeAll(bob, ada);
  }
});
