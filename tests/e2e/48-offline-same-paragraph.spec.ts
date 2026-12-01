// e2e 48: one context goes offline (no relay, no Drive), both edit the same
// paragraph, it comes back: both show the same text, with both edits in the paragraph.
import { expect, test, type Page } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, collabState, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { documentText } from './helpers';
import { startRelays, type Relays } from './relays';

const PARAGRAPH = 'Herons wade in shallow water.';
const MAIN = String.raw`\documentclass{article}
\begin{document}
${PARAGRAPH}
\end{document}
`;
const FROM_ADA = 'Early in the morning, ';
const FROM_BOB = ' They stand very still.';

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

async function cursorInParagraph(page: Page, where: 'Home' | 'End'): Promise<void> {
  await page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: 'shallow water' }).click();
  await page.keyboard.press(where);
}

test('edits of one paragraph made while one side is offline both survive', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared herons', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');

    // Bob's browser loses the network: his sockets drop and Drive cannot be reached.
    await bob.context.setOffline(true);
    await bob.page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await cursorInParagraph(ada.page, 'Home');
    await ada.page.keyboard.type(FROM_ADA);
    await cursorInParagraph(bob.page, 'End');
    await bob.page.keyboard.type(FROM_BOB);
    // Each kept its own edit.
    await expect(bob.page.locator('[data-editor-path]:not([hidden]) .cm-content')).toContainText(FROM_BOB.trim());

    // Back online: the room (and Drive) bring them together.
    await bob.context.setOffline(false);
    await bob.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(collabState(bob.page)).toHaveAttribute('data-status', 'live', { timeout: 60_000 });
    const [pageA, pageB] = [ada.page, bob.page];
    await expect.poll(async () => (await documentText(pageA)) === (await documentText(pageB)), { timeout: 60_000 }).toBe(true);
    const line = (await documentText(pageA)).split('\n').find((l) => l.includes('shallow water')) ?? '';
    expect(line).toContain(FROM_ADA.trim());
    expect(line).toContain(FROM_BOB.trim());
    expect(line).toContain(PARAGRAPH.replace('.', ''));
    await ada.page.screenshot({ path: testInfo.outputPath('ada-merged.png') });
  } finally {
    await bob?.context.setOffline(false).catch(() => {});
    await closeAll(bob, ada);
  }
});
