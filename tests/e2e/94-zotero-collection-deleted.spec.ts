import { expect, test } from '@playwright/test';
import { saveStatus } from './drive';
import { createProject, documentText } from './helpers';
import { adaLibrary, fileTree, linkCollection, linkedBar, treeFile, useZotero, zoteroDeleteCollection, zoteroFixture, zoteroReset } from './zotero';

test.beforeEach(async ({ request, context }) => {
  await zoteroReset(request);
  await useZotero(context);
});

test('the collection is deleted: Refresh says so, and the file and its link stay', async ({ page, request }, testInfo) => {
  const F = await zoteroFixture(request);
  await createProject(page, 'Zotero collection gone');
  await linkCollection(page, { key: F.keys.good, collection: 'Thesis', entries: 4 });
  const before = await documentText(page);
  expect(before).toContain('@');

  await zoteroDeleteCollection(request, adaLibrary(F), F.collections.thesis);
  const bar = linkedBar(page);
  await bar.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(bar).toHaveAttribute('data-state', 'error');
  const alert = bar.getByRole('alert');
  await expect(alert).toHaveAttribute('data-kind', 'collectionGone');
  await expect(alert).toContainText('The collection “Thesis” no longer exists in Zotero');
  await expect(alert).toContainText('The file and its link are kept');
  await page.screenshot({ path: testInfo.outputPath('collection-gone.png') });

  expect(await documentText(page)).toBe(before);
  await expect(treeFile(page, 'references.bib').locator('[data-slot="linked-mark"]')).toHaveCount(1);
  await expect(bar.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  await bar.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(bar).toHaveAttribute('data-state', 'idle');

  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');
  await page.reload();
  await expect(fileTree(page).getByText('main.tex', { exact: true })).toBeVisible();
  await treeFile(page, 'references.bib').click();
  await expect(linkedBar(page)).toContainText('From the Zotero collection “Thesis”');
  await expect.poll(() => documentText(page)).toBe(before);
});
