// e2e 120 (Review Focus 5): the search box narrows the list by any part of a name,
// without regard to case and accents ("tesis" finds "Tésis final" and "Hipótesis");
// a search clears the selection; clearing the search brings the whole list back.
import { expect, test } from '@playwright/test';
import { importProject, rowNames, selectRows, selectionBar } from './dashboard';

const sorted = (names: string[]): string[] => [...names].sort();

test('search matches any part of a name, without regard to case and accents', async ({ page }, testInfo) => {
  await page.goto('/projects');
  for (const name of ['Tésis final', 'Hipótesis', 'Seabird counts']) await importProject(page, name);
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Hipótesis', 'Seabird counts', 'Tésis final']);

  // A selection made before a search is cleared by it.
  await selectRows(page, ['Seabird counts']);
  await expect(selectionBar(page)).toBeVisible();

  const search = page.getByRole('searchbox', { name: 'Search projects', exact: true });
  await search.fill('tesis');
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Hipótesis', 'Tésis final']);
  await expect(selectionBar(page)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('search-tesis.png') });

  await search.fill('TÉSIS FIN');
  await expect.poll(async () => rowNames(page)).toEqual(['Tésis final']);

  await search.fill('BIRD');
  await expect.poll(async () => rowNames(page)).toEqual(['Seabird counts']);

  // Nothing found: the list says so, with a way back.
  await search.fill('pelican');
  await expect(page.locator('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'no-match');
  await expect(page.locator('[data-slot="list-empty"]')).toContainText('“pelican”');

  // Clearing the search brings the whole list back.
  await page.locator('[data-slot="list-empty"]').getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Hipótesis', 'Seabird counts', 'Tésis final']);
});
