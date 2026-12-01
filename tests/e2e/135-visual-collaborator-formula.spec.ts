// e2e 135 (Review Focus 3): Bob, in code mode, edits a formula that Ada sees typeset in visual
// mode. Ada's formula is typeset again with Bob's change (his cursor inside it does not turn it
// into source), her view does not jump, and her own cursor stays where it was: what she types
// next lands there.
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { documentText, editor, expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';
import { chooseMode, typesetFormulas } from './visual';

const MAIN = String.raw`\documentclass{article}
\begin{document}
First line with $a + b$ in it.

Second line.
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

/** Ada's typeset formula named by `source` (CSS escapes nothing here: no backslash in it). */
const formula = (b: Browsing, source: string) =>
  b.page.locator(`[data-editor-path]:not([hidden]) .cm-ol-visual-math[aria-label="Formula: ${source}"] [role="math"]:not([data-math-pending])`);

test('a collaborator’s edit inside a typeset formula redraws it; nothing jumps, the cursor stays', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared formulas', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    await expectOutcome(ada.page, 'ok');

    // Ada: visual mode, the formula typeset, her cursor at the end of the second line.
    await chooseMode(ada.page, 'Visual');
    await expect(formula(ada, '$a + b$')).toHaveCount(1, { timeout: 60_000 });
    await cursorAtEndOf(ada.page, 'Second line.');
    await expect(editor(ada.page)).toBeFocused();
    const scroll = await ada.page.locator('[data-editor-path]:not([hidden]) .cm-scroller').evaluate((el) => el.scrollTop);

    // Bob, in code mode: " + c" inside the formula, just before its closing dollar.
    await cursorAtEndOf(bob.page, 'First line with');
    for (let i = 0; i < '$ in it.'.length; i++) await bob.page.keyboard.press('ArrowLeft');
    await bob.page.keyboard.type(' + c');
    const bobPage = bob.page;
    await expect.poll(() => documentText(bobPage)).toContain('First line with $a + b + c$ in it.');

    // Ada: typeset again with the change; still one formula; still drawn (not source).
    await expect(formula(ada, '$a + b + c$')).toHaveCount(1, { timeout: 15_000 });
    await expect(typesetFormulas(ada.page)).toHaveCount(1);
    await expect(ada.page.locator('[data-editor-path]:not([hidden]) .cm-ol-visual-math')).toHaveCount(1);
    expect(await ada.page.locator('[data-editor-path]:not([hidden]) .cm-scroller').evaluate((el) => el.scrollTop)).toBe(scroll);
    await ada.page.screenshot({ path: testInfo.outputPath('ada.png') });

    // Her cursor did not move: what she types lands at the end of the second line.
    await expect(editor(ada.page)).toBeFocused();
    await ada.page.keyboard.type('!');
    const adaPage = ada.page;
    await expect.poll(() => documentText(adaPage)).toContain('Second line.!');
    await expect.poll(() => documentText(bobPage)).toContain('Second line.!');
  } finally {
    await closeAll(bob, ada);
  }
});
