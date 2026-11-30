// e2e 95 (Review Focus 1): a key remembered on this device brings the account back
// after a reload; "Forget key" removes it from the device: after the next reload the
// account is not connected, the key is in no storage of the page, and no request
// carries a key.
import { expect, test } from '@playwright/test';
import { createProject } from './helpers';
import { openNewFromZotero, storedText, submitKey, useZotero, zoteroClearRequests, zoteroFixture, zoteroRequests, zoteroReset } from './zotero';

test.beforeEach(async ({ request, context }) => {
  await zoteroReset(request);
  await useZotero(context);
});

test('"Forget key" removes the key from the device: after a reload nothing is connected and no request carries a key', async ({ page, request }, testInfo) => {
  const F = await zoteroFixture(request);
  await createProject(page, 'Zotero forget');

  // Connect, remembering the key on this device.
  let dialog = await openNewFromZotero(page);
  await submitKey(dialog, F.keys.good, { remember: true });
  await expect(dialog).toHaveAttribute('data-stage', 'choose');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // A reload: the remembered key brings the account back (one request, with the key in its header).
  await zoteroClearRequests(request);
  await page.reload();
  dialog = await openNewFromZotero(page);
  await expect(dialog).toHaveAttribute('data-stage', 'choose');
  await expect(dialog.locator('[data-slot="zotero-account"]')).toContainText(`Connected to Zotero as ${F.users.ada.displayName}`);
  const restored = await zoteroRequests(request);
  expect(restored[0]?.path).toBe('/keys/current');
  expect(restored[0]?.key).toBe(F.keys.good);

  // Forget the key, from the same dialog.
  await dialog.getByRole('button', { name: 'Forget key', exact: true }).click();
  await expect(dialog).toHaveAttribute('data-stage', 'connect');
  await expect(page.getByText('The Zotero key was forgotten on this device.')).toBeVisible();
  expect(await storedText(page)).not.toContain(F.keys.good);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Another reload: not connected, nothing stored, and no request carries a key (none is made at all).
  await zoteroClearRequests(request);
  await page.reload();
  dialog = await openNewFromZotero(page);
  await expect(dialog).toHaveAttribute('data-stage', 'connect');
  await expect(dialog.getByLabel('Zotero API key', { exact: true })).toHaveValue('');
  expect(await storedText(page)).not.toContain(F.keys.good);
  const after = await zoteroRequests(request);
  expect(after.filter((r) => r.key !== null)).toEqual([]);
  expect(after).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('forgotten.png') });
});
