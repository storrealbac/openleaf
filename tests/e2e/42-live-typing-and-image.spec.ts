// e2e 42: two editors in the room. Typing in either shows in the other within 2 s.
// An image added by one compiles in the other without a Drive save: Drive is down
// while it happens, so the room is the only way it can get there (Review Focus 8).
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

/** A valid 1×1 PNG, which pdfLaTeX's graphicx includes. */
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

    // Ada types; Bob sees it.
    await cursorAtEndOf(ada.page, 'Gannets dive');
    await ada.page.keyboard.type(' Typed by Ada.');
    await expect(editor(bob.page)).toContainText('Typed by Ada.', { timeout: LIVE_TIMEOUT });

    // Bob types; Ada sees it.
    await cursorAtEndOf(bob.page, 'Typed by Ada.');
    await bob.page.keyboard.type(' Typed by Bob.');
    await expect(editor(ada.page)).toContainText('Typed by Bob.', { timeout: LIVE_TIMEOUT });

    // Drive is down for both: an image Ada adds reaches Bob through the room only.
    await simDown(request, true);
    await ada.page.getByTestId('upload-files-input').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
    await expect(fileRow(ada.page, 'dot.png')).toBeVisible();
    // The upload showed the image; back to main.tex to use it.
    await fileRow(ada.page, 'main.tex').click();
    await cursorAtEndOf(ada.page, 'Typed by Bob.');
    // The image and the sentence are paragraphs of their own: on one line with the text before
    // them, TeX broke the sentence in two and the PDF's text no longer held it in one piece.
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.type('\\includegraphics[width=1cm]{dot.png}');
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.type('A gannet in the picture.');
    await expect(editor(bob.page)).toContainText('A gannet in the picture.', { timeout: LIVE_TIMEOUT });
    await expect(fileRow(bob.page, 'dot.png')).toBeVisible({ timeout: LIVE_TIMEOUT });
    // Bob compiles with it (auto-compile). Its PDF has the new line, and the compile is clean:
    // without the image's bytes it would end in a LaTeX error ("File `dot.png' not found").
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
