// e2e 53: Google's file chooser said it loaded and then shows a page of its own (its
// sign-in, an error) that answers nothing. The person closes it with the app's own
// "Cancel choosing the file", which Google's overlay cannot cover, or with Escape; the
// page is back at the approval step, with nothing about the browser, and choosing again works.
//
// The stand-in draws nothing, so the overlay is drawn here as Google's library does it (read on
// 2026-12-01): a background at z-index 1000 and a dialog with a frame at 1001, after everything
// else in <body>, whose other children without an aria-hidden of their own get aria-hidden="true".
import { expect, test, type Page } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, expectSignedInAs, invite, type Browsing } from './collab';
import { SYNC_TIMEOUT, nextPicker, simReset } from './drive';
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

/** Google's overlay over the whole page, with its z-index or the highest there is. */
async function drawOverlay(page: Page, zIndex: number): Promise<void> {
  await page.evaluate((z) => {
    for (const child of document.body.children) if (!child.hasAttribute('aria-hidden')) child.setAttribute('aria-hidden', 'true');
    const overlay = document.createElement('div');
    overlay.id = 'google-overlay';
    overlay.tabIndex = 0;
    overlay.style.cssText = `position:absolute;top:0;left:0;width:100vw;height:100vh;background:#fff;z-index:${z}`;
    const frame = document.createElement('iframe');
    frame.srcdoc = '<p>Sign in to your Google Account</p>';
    frame.style.cssText = 'width:100%;height:100%;border:0';
    overlay.append(frame);
    document.body.append(overlay);
    overlay.focus();
  }, zIndex);
}

/** The overlay goes, as the Picker's dispose() takes it away. */
async function removeOverlay(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.getElementById('google-overlay')?.remove();
    for (const child of document.body.children) if (child.getAttribute('aria-hidden') === 'true') child.removeAttribute('aria-hidden');
  });
}

test("a chooser that loaded and answers nothing is left with the app's own Cancel or with Escape, and can be opened again", async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared gannets', String.raw`\documentclass{article}
\begin{document}
Gannets dive.
\end{document}
`);
    await invite(ada.page, BOB.email, 'editor');
    await ada.context.close();
    ada = null;

    bob = await browse(browser, testInfo, BOB, relays);
    const { page } = bob;
    await page.goto(`/join#${file.id}`);
    const main = page.locator('main');
    await page.getByRole('main').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
    await expectSignedInAs(page, BOB);
    await expect(main).toHaveAttribute('data-status', 'needs-approval', { timeout: SYNC_TIMEOUT });
    const choose = page.getByRole('button', { name: 'Choose the file in Google Drive', exact: true });
    const cancel = page.getByRole('button', { name: 'Cancel choosing the file', exact: true });
    const backAtTheApprovalStep = async () => {
      await expect(cancel).toHaveCount(0);
      await removeOverlay(page);
      await expect(main).toHaveAttribute('data-status', 'needs-approval');
      await expect(main).toContainText('The file was not chosen.');
      await expect(main.getByRole('alert')).toHaveCount(0);
      await expect(choose).toBeEnabled();
      await expect(choose).toBeFocused();
    };

    // The click lands only if nothing covers the control (Playwright checks what would receive it).
    for (const zIndex of [1001, 2_147_483_647]) {
      await nextPicker(page, 'silent');
      await choose.click();
      await expect(cancel).toBeVisible();
      await drawOverlay(page, zIndex);
      await page.screenshot({ path: testInfo.outputPath(`chooser-way-out-${zIndex}.png`) });
      await cancel.click();
      await backAtTheApprovalStep();
    }

    // With the focus on Google's dialog.
    await nextPicker(page, 'silent');
    await choose.click();
    await expect(cancel).toBeVisible();
    await drawOverlay(page, 1001);
    await page.keyboard.press('Escape');
    await backAtTheApprovalStep();

    // And choosing works as before.
    await choose.click();
    await expect(page).toHaveURL(/\/p\//, { timeout: SYNC_TIMEOUT });
    await expect(cancel).toHaveCount(0);
  } finally {
    await closeAll(bob, ada);
  }
});
