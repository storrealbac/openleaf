import { expect, test } from '@playwright/test';
import { createProject } from './helpers';
import { fileTree, openNewFromZotero, submitKey, useZotero, zoteroDelay, zoteroFixture, zoteroReset } from './zotero';

test.beforeEach(async ({ request, context }) => {
  await zoteroReset(request, { userItems: 2500 });
  await useZotero(context);
});

test.afterEach(async ({ request }) => {
  await zoteroReset(request);
});

test('2,500 entries show a moving count, and Cancel leaves no file', async ({ page, request }, testInfo) => {
  const F = await zoteroFixture(request);
  await createProject(page, 'Zotero large library');
  const dialog = await openNewFromZotero(page);
  await submitKey(dialog, F.keys.good);
  await expect(dialog).toHaveAttribute('data-stage', 'choose');
  await expect(dialog.getByRole('combobox', { name: 'Collection', exact: true })).toContainText('The whole library');
  await zoteroDelay(request, 1000);
  await dialog.getByRole('button', { name: 'Fetch references', exact: true }).click();

  const fetching = dialog.locator('[data-slot="zotero-fetching"]');
  await expect(dialog).toHaveAttribute('data-stage', 'fetching');
  await expect(fetching).toHaveAttribute('data-total', '2500');
  await expect(fetching).not.toHaveAttribute('data-done', '0');
  const first = Number(await fetching.getAttribute('data-done'));
  await expect.poll(async () => Number(await fetching.getAttribute('data-done'))).toBeGreaterThan(first);
  await expect(dialog.locator('[data-slot="zotero-progress"]')).toContainText('of 2,500 entries');
  await page.screenshot({ path: testInfo.outputPath('fetching.png') });

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveAttribute('data-stage', 'fetching');
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveAttribute('data-stage', 'choose');
  await expect(dialog.locator('[data-slot="zotero-cancelled"]')).toContainText('No file was written');
  await zoteroDelay(request, 0);
  await expect(fileTree(page).getByText('references.bib')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(fileTree(page).getByText('main.tex', { exact: true })).toBeVisible();
  await expect(fileTree(page).getByText('references.bib')).toHaveCount(0);
});
