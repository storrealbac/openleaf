// e2e 51: Google's file chooser cannot load in Bob's browser (as in Brave with
// Shields on). The join page explains opening the file from Google Drive with
// "Open with" instead. Bob does that (the simulator grants the app the file, as
// Drive does), Drive calls the app's "Open with" page, and the project opens.
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, expectSignedInAs, invite, type Browsing } from './collab';
import { SIM, SYNC_TIMEOUT, nextPicker, simReset } from './drive';
import { editor, expectOutcome } from './helpers';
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

test('with the chooser unable to load, the page explains "Open with", and that route opens the project', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared fulmars', String.raw`\documentclass{article}
\begin{document}
Fulmars open with Drive.
\end{document}
`);
    await invite(ada.page, BOB.email, 'editor');
    await ada.context.close();
    ada = null;

    bob = await browse(browser, testInfo, BOB, relays);
    const { page } = bob;
    await page.goto(`/join#${file.id}`);
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
    await expectSignedInAs(page, BOB);
    await expect(main).toHaveAttribute('data-status', 'needs-approval', { timeout: SYNC_TIMEOUT });
    await nextPicker(page, 'unavailable');
    await main.getByRole('button', { name: 'Choose the file in Google Drive', exact: true }).click();
    await expect(main).toHaveAttribute('data-status', 'chooser-unavailable', { timeout: SYNC_TIMEOUT });
    await expect(main).toContainText('“Open with”');
    await expect(main.getByRole('link', { name: 'Open Google Drive' })).toHaveAttribute('href', 'https://drive.google.com/drive/shared-with-me');
    // The page says it as an alert, so a screen reader announces it too.
    await expect(main.getByRole('alert')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('chooser-unavailable.png') });

    // Once the browser allows the chooser, "Try again" opens it from here. Bob closes it this time.
    await nextPicker(page, 'cancel');
    await expect(main.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(main).toHaveAttribute('data-status', 'needs-approval', { timeout: SYNC_TIMEOUT });
    await expect(main).toContainText('The file was not chosen.');

    // In Drive: "Open with" grants the app this file for Bob, then opens the app's Open URL with a state.
    const granted = await request.post(`${SIM}/__sim/files/${encodeURIComponent(file.id)}/open-with`, { data: { email: BOB.email } });
    expect(((await granted.json()) as { granted?: boolean }).granted).toBe(true);
    const state = JSON.stringify({ ids: [file.id], action: 'open', userId: 'bob-drive-user-id' });
    await page.goto(`/open?state=${encodeURIComponent(state)}`);
    // A fresh page load: signed out again (the fake sign-in lives in the page).
    await main.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
    await expect(page).toHaveURL(/\/p\//, { timeout: SYNC_TIMEOUT });
    await expectOutcome(page, 'ok');
    await expect(editor(page)).toContainText('Fulmars open with Drive.');
  } finally {
    await closeAll(bob, ada);
  }
});
