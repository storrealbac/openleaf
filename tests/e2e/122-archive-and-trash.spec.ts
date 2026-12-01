import { expect, test } from '@playwright/test';
import { BOB } from './collab';
import { asPerson, clearSimRequests, importProject, listEntry, listHeading, projectAction, rowNames, selectRows, selectionBar, shareInDrive } from './dashboard';
import { projectList, saveToDrive, signIn, simRequests, simReset, useDrive, waitForOneFile } from './drive';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

const sorted = (names: string[]): string[] => [...names].sort();

test('archive and trash are this person’s own: between lists and back, through a reload, nothing sent to Drive', async ({ page, request, browser }, testInfo) => {
  await page.goto('/projects');
  await importProject(page, 'Puffin census');
  await importProject(page, 'Gull survey');
  await signIn(page);
  await saveToDrive(page, 'Puffin census');
  const file = await waitForOneFile(request, 'Puffin census.texproj');
  await shareInDrive(request, file.id, BOB);
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await clearSimRequests(request);

  await projectAction(page, 'Puffin census', 'Archive');
  await expect.poll(async () => rowNames(page)).toEqual(['Gull survey']);
  await expect(listHeading(page)).toBeFocused();
  await expect(listEntry(page, 'archived')).toContainText('1');
  await listEntry(page, 'archived').click();
  await expect(listHeading(page)).toHaveText('Archived projects');
  await expect.poll(async () => rowNames(page)).toEqual(['Puffin census']);

  await listEntry(page, 'all').click();
  await selectRows(page, ['Gull survey']);
  await expect(selectionBar(page)).toContainText('1 selected');
  await selectionBar(page).getByRole('button', { name: 'Move to trash', exact: true }).click();
  await expect(page.locator('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'all');
  await listEntry(page, 'trashed').click();
  await expect.poll(async () => rowNames(page)).toEqual(['Gull survey']);
  await page.screenshot({ path: testInfo.outputPath('trash.png') });

  await page.reload();
  await expect(listEntry(page, 'archived')).toContainText('1');
  await expect(listEntry(page, 'trashed')).toContainText('1');
  await expect(listEntry(page, 'all')).toContainText('0');

  await listEntry(page, 'trashed').click();
  await selectRows(page, ['Gull survey']);
  await selectionBar(page).getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.locator('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'trashed');
  await listEntry(page, 'archived').click();
  await projectAction(page, 'Puffin census', 'Unarchive');
  await expect(page.locator('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'archived');
  await listEntry(page, 'all').click();
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Gull survey', 'Puffin census']);

  await projectAction(page, 'Puffin census', 'Archive');
  await page.reload();
  await expect(listEntry(page, 'archived')).toContainText('1');

  expect(await simRequests(request)).toEqual([]);

  const bob = await asPerson(browser, testInfo, BOB);
  try {
    await expect(projectList(bob.page)).toHaveAttribute('data-status', 'ready');
    await expect.poll(async () => rowNames(bob.page)).toEqual(['Puffin census']);
    await expect(listEntry(bob.page, 'shared')).toContainText('1');
    await expect(listEntry(bob.page, 'archived')).toContainText('0');
    await expect(listEntry(bob.page, 'trashed')).toContainText('0');
  } finally {
    await bob.context.close();
  }
});
