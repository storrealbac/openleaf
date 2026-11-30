// e2e 103: the symbol palette inserts at the editor's cursor and typing goes on in the
// text; a construct leaves the cursor in its first braces; the project compiles. For a
// viewer of the same project the palette is absent: no control, no palette command.
import { expect, test } from '@playwright/test';
import { ADA, CY, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, documentText, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { expectCompiledAfter, finishedCompiles } from './compile-tools';
import { simReset } from './drive';
import { lineWith, openSymbols, symbolPalette, symbolsButton } from './editor-aids';
import { editor, expectOutcome, expectPdfText } from './helpers';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
The angle is $ $.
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

test('a symbol goes in at the cursor and compiles; a viewer has no palette', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let cy: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared numbats', MAIN);
    const { page } = ada;
    await expectOutcome(page, 'ok');

    // The cursor inside the formula, before its closing dollar. (The formula holds a space:
    // two dollars with nothing between them would open a displayed formula, which does not compile.)
    await cursorAtEndOf(page, 'The angle is $ $.');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');

    const before = await finishedCompiles(page);
    const palette = await openSymbols(page);
    await palette.getByRole('searchbox', { name: 'Search symbols' }).fill('theta');
    const theta = palette.getByRole('option', { name: 'lowercase theta, \\theta', exact: true });
    await expect(theta).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('palette.png') });
    await theta.click();
    // The editor has the focus back, and typing goes on after the symbol.
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type('+1');
    await expect(lineWith(page, 'The angle is')).toHaveText('The angle is $ \\theta+1$.');

    // A construct, from the search field with Enter: the cursor lands in its first braces.
    await palette.getByRole('searchbox', { name: 'Search symbols' }).fill('\\frac');
    await expect(palette.getByRole('option', { name: 'fraction, \\frac{}{}', exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type('a');
    await expect(lineWith(page, 'The angle is')).toHaveText('The angle is $ \\theta+1\\frac{a}{}$.');

    await expectCompiledAfter(page, before);
    await expectOutcome(page, 'ok');
    await expectPdfText(page, 'The angle is');

    // Cy views the same project: no symbol control, no palette command.
    cy = await browse(browser, testInfo, CY, relays);
    await shareAndJoin(ada, cy, file, 'viewer');
    // Cy's editor draws Ada's caret label inside the line: read the text without it.
    const cyPage = cy.page;
    await expect.poll(() => documentText(cyPage)).toContain('\\frac{a}{}');
    await expect(cy.page.locator('[data-slot="read-only"]')).toBeVisible();
    await expect(symbolsButton(cy.page)).toHaveCount(0);
    await expect(symbolPalette(cy.page)).toHaveCount(0);
    await cy.page.getByRole('banner', { name: 'Project toolbar' }).locator('[data-slot="more-menu"]').click();
    await cy.page.getByRole('menuitem', { name: 'Command palette' }).click();
    const commands = cy.page.getByRole('dialog', { name: 'Command palette' });
    await expect(commands).toBeVisible();
    await expect(commands.getByRole('option', { name: 'Open the editor settings', exact: true })).toBeVisible();
    await expect(commands.getByRole('option', { name: 'Show the symbol palette', exact: true })).toHaveCount(0);
    await cy.page.keyboard.press('Escape');
    await expect(commands).toBeHidden();
  } finally {
    await closeAll(cy, ada);
  }
});
