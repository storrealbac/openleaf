import { expect, test } from '@playwright/test';
import { ADA, BOB, LIVE_TIMEOUT, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { chooseIn, clickLineStart, closeEditorSettings, openEditorSettings, vimMode } from './editor-aids';
import { documentText, expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Alpha line.
Beta line.
Gamma line.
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

test('Vim keys edit as Vim does, survive a reload, and stay in this browser', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared bilbies', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    const { page } = ada;

    const dialog = await openEditorSettings(page);
    await chooseIn(page, dialog, 'Key bindings', 'Vim');
    await expect(dialog.locator('[data-slot="key-binding-collisions"]')).toBeVisible();
    await closeEditorSettings(page);
    await expect(vimMode(page)).toHaveText('Normal mode');

    await clickLineStart(page, 'Beta line.');
    await page.keyboard.press('d');
    await page.keyboard.press('d');
    await expect.poll(() => documentText(page)).not.toContain('Beta line.');
    expect(await documentText(page)).toContain('Alpha line.\nGamma line.');
    await page.keyboard.press('u');
    await expect.poll(() => documentText(page)).toContain('Alpha line.\nBeta line.\nGamma line.');

    await clickLineStart(page, 'Beta line.');
    await page.keyboard.press('i');
    await expect(vimMode(page)).toHaveText('Insert mode');
    await page.keyboard.type('Vim ');
    await page.keyboard.press('Escape');
    await expect(vimMode(page)).toHaveText('Normal mode');
    await expect.poll(() => documentText(page)).toContain('Alpha line.\nVim Beta line.\nGamma line.');
    const bobsPage = bob.page;
    await expect.poll(() => documentText(bobsPage), { timeout: LIVE_TIMEOUT }).toContain('Vim Beta line.');
    await page.screenshot({ path: testInfo.outputPath('ada-vim.png') });

    await expect(vimMode(bob.page)).toHaveCount(0);
    const bobs = await openEditorSettings(bob.page);
    await expect(bobs.getByRole('combobox', { name: 'Key bindings', exact: true })).toContainText('Standard');
    await closeEditorSettings(bob.page);
    await clickLineStart(bob.page, 'Gamma line.');
    await bob.page.keyboard.press('Home');
    await bob.page.keyboard.type('x');
    const bobPage = bob.page;
    await expect.poll(() => documentText(bobPage)).toContain('Vim Beta line.\nxGamma line.');
    await expect.poll(() => documentText(page), { timeout: LIVE_TIMEOUT }).toContain('xGamma line.');

    await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
    await page.reload();
    await expectOutcome(page, 'ok');
    await expect(vimMode(page)).toHaveText('Normal mode');
    const again = await openEditorSettings(page);
    await expect(again.getByRole('combobox', { name: 'Key bindings', exact: true })).toContainText('Vim');
    await closeEditorSettings(page);
  } finally {
    await closeAll(bob, ada);
  }
});
