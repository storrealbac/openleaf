// e2e 93 (Review Focus 2): a library of 2,500 entries arrives in pages, with a count
// on screen that moves; the dialog cannot be dismissed by accident while it does;
// Cancel works at once and leaves no file, also after a reload.
import { expect, test } from '@playwright/test';
import { createProject } from './helpers';
import { fileTree, openNewFromZotero, submitKey, useZotero, zoteroDelay, zoteroFixture, zoteroReset } from './zotero';

test.beforeEach(async ({ request, context }) => {
  await zoteroReset(request, { userItems: 2500 });
  await useZotero(context);
});

test.afterEach(async ({ request }) => {
  // The simulator is shared: the next test starts from the fixture without a delay.
  await zoteroReset(request);
});

test('2,500 entries show a moving count, and Cancel leaves no file', async ({ page, request }, testInfo) => {
  const F = await zoteroFixture(request);
  await createProject(page, 'Zotero large library');
  const dialog = await openNewFromZotero(page);
  await submitKey(dialog, F.keys.good);
  await expect(dialog).toHaveAttribute('data-stage', 'choose');
  // The whole of Ada's library (the default), 2,500 entries in 25 pages, each answer held 1 s (about 7 s in all, with 4 pages at once): time to see the count move and cancel.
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

  // Escape does not close it while it fetches, and there is no close button.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveAttribute('data-stage', 'fetching');
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);

  // Cancel: at once, back to the choice, nothing written.
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveAttribute('data-stage', 'choose');
  await expect(dialog.locator('[data-slot="zotero-cancelled"]')).toContainText('No file was written');
  await zoteroDelay(request, 0);
  await expect(fileTree(page).getByText('references.bib')).toHaveCount(0);

  // Still nothing after the page is loaded again from what was saved.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(fileTree(page).getByText('main.tex', { exact: true })).toBeVisible();
  await expect(fileTree(page).getByText('references.bib')).toHaveCount(0);
});
