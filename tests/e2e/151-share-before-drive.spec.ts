import { expect, test } from '@playwright/test';
import { ADA, browse, closeAll, e2eOrigin, openShareDialog, shareRow, type Browsing } from './collab';
import { SIM, SYNC_TIMEOUT, saveStatus, simReset, waitForOneFile } from './drive';
import { createProject } from './helpers';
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

test('Share on a project not yet in Drive saves it first, keeps the page, and then lists its owner', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const { page } = ada;
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await createProject(page, 'Unsaved terns');
    await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');
    await expect(saveStatus(page)).toHaveAttribute('data-sync', 'local-only');

    const dialog = await openShareDialog(page);
    await expect(dialog).toHaveAttribute('data-stage', 'not-in-drive');

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`${SIM}/**`, async (route) => {
      if (route.request().method() === 'POST' && /\/upload\//.test(route.request().url())) await held;
      await route.continue();
    });

    const save = dialog.getByRole('button', { name: 'Save to Google Drive', exact: true });
    await save.click();
    await expect(saveStatus(page)).toHaveAttribute('data-sync', 'syncing');
    await expect(dialog).toHaveAttribute('data-stage', 'not-in-drive');
    await expect(dialog.getByRole('button', { name: /Saving/ })).toBeDisabled();
    await expect(dialog.locator('[data-slot="share-error"]')).toHaveCount(0);
    await expect(page.getByText('Application Error')).toHaveCount(0);

    release();
    await waitForOneFile(request, 'Unsaved terns.texproj');
    await expect(dialog).toHaveAttribute('data-stage', 'ready', { timeout: SYNC_TIMEOUT });
    await expect(shareRow(dialog, ADA.email)).toHaveAttribute('data-role', 'owner');
    await expect(dialog.locator('[data-slot="share-error"]')).toHaveCount(0);
    await expect(page.getByText('Application Error')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await closeAll(ada);
  }
});
