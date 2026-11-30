// e2e 136: the mode belongs to the device. Ada chooses visual: it is kept in her browser (and
// survives a reload), never written into the project, so Bob, a second account in the same
// project, still edits in code. Cy, a viewer, may switch to visual too: everything is drawn,
// there is no formatting toolbar, and he cannot change the text.
import { expect, test } from '@playwright/test';
import { ADA, BOB, CY, adaOpensSharedProject, browse, closeAll, documentText, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { thirdJoins } from './chat';
import { simReset } from './drive';
import { expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';
import { chooseMode, drawn, editorRoot, modeRadio, storedSettings, toolbar } from './visual';

const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Habitat}
Quokkas live on \textbf{Rottnest Island}.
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

test('the mode is this browser’s: it survives a reload and reaches nobody else; a viewer sees visual mode', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  let cy: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared wallabies', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    cy = await browse(browser, testInfo, CY, relays);
    await thirdJoins(ada, bob, cy, file, 'viewer');

    // Ada: visual, kept in her browser's editor settings.
    await chooseMode(ada.page, 'Visual');
    await expect(drawn(ada.page, 'cm-ol-visual-heading')).toHaveText('Habitat');
    expect((await storedSettings(ada.page))['mode']).toBe('visual');

    // Bob: still code; nothing came through the project.
    await expect(modeRadio(bob.page, 'Code')).toHaveAttribute('aria-checked', 'true');
    await expect(editorRoot(bob.page)).not.toHaveClass(/cm-ol-visualMode/);
    expect((await storedSettings(bob.page))['mode'] ?? 'source').toBe('source');
    const bobPage = bob.page;
    await expect.poll(() => documentText(bobPage)).toContain('\\section{Habitat}');

    // Cy, a viewer: he may switch; everything is drawn; no toolbar; typing changes nothing.
    await expect(cy.page.locator('[data-slot="read-only"]')).toBeVisible();
    await chooseMode(cy.page, 'Visual');
    await expect(drawn(cy.page, 'cm-ol-visual-heading')).toHaveText('Habitat');
    await expect(drawn(cy.page, 'cm-ol-visual-bold')).toHaveText('Rottnest Island');
    await expect(toolbar(cy.page)).toHaveCount(0);
    const cyPage = cy.page;
    const seen = await documentText(cyPage);
    await drawn(cy.page, 'cm-ol-visual-bold').click();
    await cy.page.keyboard.type('zz');
    await cy.page.keyboard.press('Backspace');
    // Read-only: everything stays drawn even with his cursor in it, and the text is the same.
    await expect(drawn(cy.page, 'cm-ol-visual-bold')).toHaveText('Rottnest Island');
    expect(await documentText(cyPage)).toBe(seen);
    await expect.poll(() => documentText(bobPage)).toContain('Quokkas live on \\textbf{Rottnest Island}.');
    expect(await documentText(bobPage)).not.toContain('zz');
    await cy.page.screenshot({ path: testInfo.outputPath('cy-viewer.png') });

    // A reload keeps Ada's choice. Last, because a reload signs the account out.
    await expect(ada.page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
    await ada.page.reload();
    await expectOutcome(ada.page, 'ok');
    await expect(modeRadio(ada.page, 'Visual')).toHaveAttribute('aria-checked', 'true');
    await expect(editorRoot(ada.page)).toHaveClass(/cm-ol-visualMode/);
    await expect(drawn(ada.page, 'cm-ol-visual-heading')).toHaveText('Habitat');
  } finally {
    await closeAll(cy, bob, ada);
  }
});
