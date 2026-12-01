import { expect, test } from '@playwright/test';
import { ADA, BOB, CY, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { thirdJoins } from './chat';
import { simReset } from './drive';
import { documentText, expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';
import { chooseMode, drawn, editorRoot, modeRadio, toolbar } from './visual';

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

    await chooseMode(ada.page, 'Visual');
    await expect(drawn(ada.page, 'cm-ol-visual-heading')).toHaveText('Habitat');

    await expect(modeRadio(bob.page, 'Code')).toHaveAttribute('aria-checked', 'true');
    await expect(editorRoot(bob.page)).not.toHaveClass(/cm-ol-visualMode/);
    const bobPage = bob.page;
    await expect.poll(() => documentText(bobPage)).toContain('\\section{Habitat}');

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
    await expect(drawn(cy.page, 'cm-ol-visual-bold')).toHaveText('Rottnest Island');
    expect(await documentText(cyPage)).toBe(seen);
    await expect.poll(() => documentText(bobPage)).toContain('Quokkas live on \\textbf{Rottnest Island}.');
    expect(await documentText(bobPage)).not.toContain('zz');
    await cy.page.screenshot({ path: testInfo.outputPath('cy-viewer.png') });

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
