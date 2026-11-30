// e2e 104: Vim key bindings, chosen in the editor settings. `dd`, `u`, `i`, typing and
// Esc change the text as Vim would (and the change reaches a collaborator); the choice
// survives a reload; Bob, a second account in the same shared project, still has the
// standard keys, because the choice belongs to Ada's browser.
import { expect, test } from '@playwright/test';
import { ADA, BOB, LIVE_TIMEOUT, adaOpensSharedProject, browse, closeAll, documentText, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { chooseIn, clickLineStart, closeEditorSettings, openEditorSettings, vimMode } from './editor-aids';
import { expectOutcome } from './helpers';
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

    // Ada chooses Vim: the editor shows its mode line, in normal mode.
    const dialog = await openEditorSettings(page);
    await chooseIn(page, dialog, 'Key bindings', 'Vim');
    await expect(dialog.locator('[data-slot="key-binding-collisions"]')).toBeVisible();
    await closeEditorSettings(page);
    await expect(vimMode(page)).toHaveText('Normal mode');

    // dd deletes the line; u brings it back. (No edit came before dd: it is an undo step of its own.)
    await clickLineStart(page, 'Beta line.');
    await page.keyboard.press('d');
    await page.keyboard.press('d');
    await expect.poll(() => documentText(page)).not.toContain('Beta line.');
    expect(await documentText(page)).toContain('Alpha line.\nGamma line.');
    await page.keyboard.press('u');
    await expect.poll(() => documentText(page)).toContain('Alpha line.\nBeta line.\nGamma line.');

    // i, typing, Esc: inserted before the cursor, back in normal mode.
    await clickLineStart(page, 'Beta line.');
    await page.keyboard.press('i');
    await expect(vimMode(page)).toHaveText('Insert mode');
    await page.keyboard.type('Vim ');
    await page.keyboard.press('Escape');
    await expect(vimMode(page)).toHaveText('Normal mode');
    // Read without the other person's caret label, which the editor draws inside the lines.
    await expect.poll(() => documentText(page)).toContain('Alpha line.\nVim Beta line.\nGamma line.');
    // Bob's editor draws Ada's caret label inside the line: read the text without it.
    const bobsPage = bob.page;
    await expect.poll(() => documentText(bobsPage), { timeout: LIVE_TIMEOUT }).toContain('Vim Beta line.');
    await page.screenshot({ path: testInfo.outputPath('ada-vim.png') });

    // Bob still has the standard keys: no mode line, the select says so, and `x` types an x.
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

    // A reload keeps Ada's choice: it is in this browser. Last, because a reload signs the account out.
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
