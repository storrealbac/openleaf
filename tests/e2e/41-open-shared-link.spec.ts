// e2e 41: a second account opens the share link. Signed out, the page offers to
// sign in; Drive does not let the app read a file shared with Bob until he approves
// it for the app, so the page asks; he approves through Google's chooser (the
// stand-in, which grants through the simulator), and the project opens as his,
// editable, in step with Drive, and live in the room with Ada.
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, expectLive, expectSignedInAs, invite, type Browsing } from './collab';
import { SYNC_TIMEOUT, expectSync, simReset } from './drive';
import { editor, expectOutcome, expectPdfText } from './helpers';
import { startRelays, type Relays } from './relays';

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a second account opens the link, approves the file, and the project opens', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared puffins', String.raw`\documentclass{article}
\begin{document}
\section{Puffins on Skomer}
Shared with Bob.
\end{document}
`);
    await invite(ada.page, BOB.email, 'editor');

    bob = await browse(browser, testInfo, BOB, relays);
    const { page } = bob;
    await page.goto(`/join#${file.id}`);
    const main = page.getByRole('main');
    await expect(main).toHaveAttribute('data-status', 'signed-out');
    await expect(main).toContainText('Sign in with the Google account it was shared with');
    await main.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
    await expectSignedInAs(page, BOB);

    await expect(main).toHaveAttribute('data-status', 'needs-approval', { timeout: SYNC_TIMEOUT });
    await page.screenshot({ path: testInfo.outputPath('needs-approval.png') });
    await main.getByRole('button', { name: 'Choose the file in Google Drive', exact: true }).click();
    await expect(page).toHaveURL(/\/p\//, { timeout: SYNC_TIMEOUT });
    await expectOutcome(page, 'ok');

    await expect(editor(page)).toContainText('Shared with Bob.');
    await expectPdfText(page, 'Puffins on Skomer');
    await expectSync(page, 'synced');
    // An editor: nothing says read-only.
    await expect(page.locator('[data-slot="read-only"]')).toHaveCount(0);
    await expectLive(page, 2, 1);
    await expectLive(ada.page, 2, 1);
    await page.screenshot({ path: testInfo.outputPath('bob-opened.png') });

    // On his projects page it is now a project of this browser, in Drive.
    await page.getByRole('link', { name: 'Back to projects' }).click();
    const row = page.getByRole('region', { name: 'Your projects' }).getByRole('listitem');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-remote', 'linked');
  } finally {
    await closeAll(bob, ada);
  }
});
