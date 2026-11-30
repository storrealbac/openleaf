// e2e 46: the editor that saves for the room closes its tab; the other, which stood
// by, takes over and uploads its new change to Drive within 40 s.
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, collabState, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { expectSync, simReset } from './drive';
import { startRelays, type Relays } from './relays';
import { projectFile } from './room';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Shags and cormorants.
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

test('the saver closes its tab; the other uploads within 40 s', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared shags', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    await expectSync(ada.page, 'synced');
    await expectSync(bob.page, 'synced');

    await expect(collabState(ada.page)).toHaveAttribute('data-saver', /^(me|peer)$/);
    const adaSaves = (await collabState(ada.page).getAttribute('data-saver')) === 'me';
    const [saver, standby] = adaSaves ? [ada, bob] : [bob, ada];
    await expect(collabState(standby.page)).toHaveAttribute('data-saver', 'peer');

    // The saver's tab goes away (no goodbye: the page is just closed).
    await saver.page.close();

    // The one left types; nobody else can save it.
    await cursorAtEndOf(standby.page, 'Shags and cormorants.');
    await standby.page.keyboard.type(' Saved by the one who stayed.');
    const typedAt = Date.now();
    await expect
      .poll(async () => (await projectFile(request, file.id)).get('main.tex')?.toString('utf8') ?? '', { timeout: 40_000, intervals: [1_000] })
      .toContain('Saved by the one who stayed.');
    expect(Date.now() - typedAt).toBeLessThanOrEqual(40_000);
    // It saves for itself now.
    await expect(collabState(standby.page)).toHaveAttribute('data-saver', 'me', { timeout: 30_000 });
    await expectSync(standby.page, 'synced');
  } finally {
    await closeAll(bob, ada);
  }
});
