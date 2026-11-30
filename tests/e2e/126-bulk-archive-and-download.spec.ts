// e2e 126: three selected projects are archived in one action (the bar says how many
// are selected; the header checkbox selects the rows shown) and downloaded as three
// zips, each the project's export.
import { expect, test, type Download } from '@playwright/test';
import { importProject, listEntry, listHeading, rowNames, selectRows, selectionBar, SMALL_MAIN } from './dashboard';
import { bytesOf } from './helpers';
import { readZip } from './zip';

const NAMES = ['Fulmar notes', 'Shag colony', 'Skua attacks'];

test('three projects archived in one action and downloaded as three zips', async ({ page }, testInfo) => {
  await page.goto('/projects');
  for (const name of [...NAMES, 'Left alone']) await importProject(page, name);

  await selectRows(page, NAMES);
  await expect(selectionBar(page)).toContainText('3 selected');
  // The header checkbox says some are selected.
  const all = page.getByRole('checkbox', { name: 'Select all projects shown', exact: true });
  expect(await all.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(true);
  await selectionBar(page).getByRole('button', { name: 'Archive', exact: true }).click();
  await expect.poll(async () => rowNames(page)).toEqual(['Left alone']);
  await expect(selectionBar(page)).toHaveCount(0);
  await expect(listHeading(page)).toBeFocused();
  await expect(listEntry(page, 'archived')).toContainText('3');

  // In the archive: the header checkbox selects the three, and Download gives three zips.
  await listEntry(page, 'archived').click();
  await all.check();
  await expect(selectionBar(page)).toContainText('3 selected');
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  await selectionBar(page).getByRole('button', { name: 'Download', exact: true }).click();
  await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(3);
  expect(downloads.map((d) => d.suggestedFilename()).sort()).toEqual(NAMES.map((n) => `${n}.zip`));
  for (const d of downloads) {
    const files = readZip(await bytesOf(d));
    expect(files.get('main.tex')?.toString('utf8')).toBe(SMALL_MAIN);
  }
  await page.screenshot({ path: testInfo.outputPath('archive-selected.png') });
});
