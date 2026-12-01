// e2e 47 (Review Focus 3): one of the two relays is killed while both type: no
// character is lost and both end equal. Both killed: both say they work alone (and
// keep editing). Both started again: both rejoin and end equal, with every edit.
import { expect, test, type Page } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, collabState, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { documentText } from './helpers';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Ada writes here.

Bob writes here.
\end{document}
`;

/** Reconnecting backs off up to 30 s (plus 20%) before a try; then a sync request and its answer. */
const REJOIN_TIMEOUT = 60_000;

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

async function typeWords(page: Page, line: string, words: readonly string[]): Promise<void> {
  await cursorAtEndOf(page, line);
  for (const w of words) await page.keyboard.type(` ${w}`, { delay: 20 });
}

async function expectEqual(a: Page, b: Page, mustHave: readonly string[], timeout: number): Promise<void> {
  await expect.poll(async () => (await documentText(a)) === (await documentText(b)), { timeout }).toBe(true);
  const text = await documentText(a);
  for (const m of mustHave) expect(text).toContain(m);
}

test('a relay dies while both type; then both; then both come back: nothing is lost', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared failover', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    await expect(collabState(ada.page)).toHaveAttribute('data-relays', '2');
    await expect(collabState(bob.page)).toHaveAttribute('data-relays', '2');

    // One relay dies in the middle of the typing.
    const typing = Promise.all([
      typeWords(ada.page, 'Ada writes here.', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']),
      typeWords(bob.page, 'Bob writes here.', ['b1', 'b2', 'b3', 'b4', 'b5', 'b6']),
    ]);
    await relays.kill(0);
    await typing;
    await expect(collabState(ada.page)).toHaveAttribute('data-relays', '1', { timeout: 20_000 });
    await expect(collabState(bob.page)).toHaveAttribute('data-relays', '1', { timeout: 20_000 });
    await expectEqual(ada.page, bob.page, ['a6', 'b6'], 20_000);

    // Both die: each says it works alone, and editing goes on.
    await relays.kill(1);
    for (const p of [ada.page, bob.page]) {
      await expect(collabState(p)).toHaveAttribute('data-status', 'unreachable', { timeout: 20_000 });
      await expect(collabState(p)).toHaveAttribute('data-reason', 'no-relay');
    }
    await expect(collabState(ada.page)).toContainText('Working alone');
    await ada.page.screenshot({ path: testInfo.outputPath('working-alone.png') });
    await typeWords(ada.page, 'Ada writes here.', ['alone-a']);
    await typeWords(bob.page, 'Bob writes here.', ['alone-b']);

    // Back: both rejoin and end equal, with what each typed alone.
    await relays.start(0);
    await relays.start(1);
    for (const p of [ada.page, bob.page]) {
      await expect(collabState(p)).toHaveAttribute('data-status', 'live', { timeout: REJOIN_TIMEOUT });
      await expect(collabState(p)).toHaveAttribute('data-people', '2', { timeout: REJOIN_TIMEOUT });
    }
    await expectEqual(ada.page, bob.page, ['a6', 'b6', 'alone-a', 'alone-b'], REJOIN_TIMEOUT);
  } finally {
    await closeAll(bob, ada);
  }
});
