// e2e 43: each editor sees the other's cursor in the text, with their name, and the
// people present in the top bar name them (also to assistive technology).
import { expect, test, type Page } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, e2eOrigin, peoplePresent, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Albatrosses glide for hours.

Petrels skim the waves.
\end{document}
`;

/** The other person's caret label in the visible editor (drawn by @lib/editor, hidden from assistive technology). */
const caretOf = (page: Page, name: string) => page.locator('[data-editor-path]:not([hidden]) .cm-remoteCaretLabel', { hasText: name });

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test("each sees the other's cursor with its name", async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared albatrosses', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');

    await cursorAtEndOf(ada.page, 'Albatrosses glide');
    await cursorAtEndOf(bob.page, 'Petrels skim');
    await expect(caretOf(ada.page, BOB.name)).toBeVisible({ timeout: 10_000 });
    await expect(caretOf(bob.page, ADA.name)).toBeVisible({ timeout: 10_000 });
    await expect(caretOf(ada.page, BOB.name)).toHaveText(BOB.name);
    // Exactly one other caret each: one's own cursor is not drawn as a remote one.
    await expect(ada.page.locator('[data-editor-path]:not([hidden]) .cm-remoteCaretLabel')).toHaveCount(1);
    await expect(bob.page.locator('[data-editor-path]:not([hidden]) .cm-remoteCaretLabel')).toHaveCount(1);

    // The caret follows: Bob moves to Ada's line, and Ada sees his label on that line.
    await cursorAtEndOf(bob.page, 'Albatrosses glide');
    await expect(ada.page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: 'Albatrosses glide' }).locator('.cm-remoteCaretLabel')).toHaveText(BOB.name, { timeout: 10_000 });

    // The people present: named in the control, and in its list with their file.
    await expect(peoplePresent(ada.page)).toHaveAccessibleName(`Here with you: ${BOB.name}`);
    await peoplePresent(ada.page).click();
    const item = ada.page.getByRole('menuitem', { name: new RegExp(BOB.name) });
    await expect(item).toContainText('in main.tex');
    await expect(item).toContainText('Editor');
    await ada.page.keyboard.press('Escape');
    await ada.page.screenshot({ path: testInfo.outputPath('ada-sees-bob.png') });
    await bob.page.screenshot({ path: testInfo.outputPath('bob-sees-ada.png') });
  } finally {
    await closeAll(bob, ada);
  }
});
