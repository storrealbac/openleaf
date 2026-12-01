import { expect, test } from '@playwright/test';
import { ADA, BOB, LIVE_TIMEOUT, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simDown, simReset } from './drive';
import { editor, expectOutcome, expectPdfText } from './helpers';
import { fileRow } from './actions';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
Gannets dive from height.
\end{document}
`;

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async ({ request }) => {
  await simDown(request, false);
  await relays?.stopAll();
  relays = null;
});

test('typing shows in the other context within 2 s, and an added image compiles there', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared gannets', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');

    await cursorAtEndOf(ada.page, 'Gannets dive');
    await ada.page.keyboard.type(' Typed by Ada.');
    await expect(editor(bob.page)).toContainText('Typed by Ada.', { timeout: LIVE_TIMEOUT });

    await cursorAtEndOf(bob.page, 'Typed by Ada.');
    await bob.page.keyboard.type(' Typed by Bob.');
    await expect(editor(ada.page)).toContainText('Typed by Bob.', { timeout: LIVE_TIMEOUT });

    await simDown(request, true);
    await ada.page.getByTestId('upload-files-input').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
    await expect(fileRow(ada.page, 'dot.png')).toBeVisible();
    await fileRow(ada.page, 'main.tex').click();
    await cursorAtEndOf(ada.page, 'Typed by Bob.');
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.type('\\includegraphics[width=1cm]{dot.png}');
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.type('A gannet in the picture.');
    await expect(editor(bob.page)).toContainText('A gannet in the picture.', { timeout: LIVE_TIMEOUT });
    await expect(fileRow(bob.page, 'dot.png')).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expectPdfText(bob.page, 'A gannet in the picture.');
    await expectOutcome(bob.page, 'ok');
    await expectPdfText(ada.page, 'A gannet in the picture.');
    await expectOutcome(ada.page, 'ok');
    await bob.page.screenshot({ path: testInfo.outputPath('bob-with-image.png') });
  } finally {
    await simDown(request, false);
    await closeAll(bob, ada);
  }
});
