// e2e 122 (Review Focus 1): archive and trash move a project between the lists and
// back, survive a reload, send nothing to Drive (the simulator's request log stays
// empty), and leave a collaborator's list as it was.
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
  // From here on, Drive must hear nothing.
  await clearSimRequests(request);

  // Archive from the row's menu: out of "All projects", into "Archived projects".
  await projectAction(page, 'Puffin census', 'Archive');
  await expect.poll(async () => rowNames(page)).toEqual(['Gull survey']);
  // The row left: the focus is on the list's heading.
  await expect(listHeading(page)).toBeFocused();
  await expect(listEntry(page, 'archived')).toContainText('1');
  await listEntry(page, 'archived').click();
  await expect(listHeading(page)).toHaveText('Archived projects');
  await expect.poll(async () => rowNames(page)).toEqual(['Puffin census']);

  // Trash from the selection: out of "All projects", into "Trashed projects" (and out of nothing else).
  await listEntry(page, 'all').click();
  await selectRows(page, ['Gull survey']);
  await expect(selectionBar(page)).toContainText('1 selected');
  await selectionBar(page).getByRole('button', { name: 'Move to trash', exact: true }).click();
  await expect(page.locator('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'all');
  await listEntry(page, 'trashed').click();
  await expect.poll(async () => rowNames(page)).toEqual(['Gull survey']);
  await page.screenshot({ path: testInfo.outputPath('trash.png') });

  // Both survive a reload.
  await page.reload();
  await expect(listEntry(page, 'archived')).toContainText('1');
  await expect(listEntry(page, 'trashed')).toContainText('1');
  await expect(listEntry(page, 'all')).toContainText('0');

  // Back: restore from the trash (selection bar), unarchive from the archive (row menu).
  await listEntry(page, 'trashed').click();
  await selectRows(page, ['Gull survey']);
  await selectionBar(page).getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.locator('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'trashed');
  await listEntry(page, 'archived').click();
  await projectAction(page, 'Puffin census', 'Unarchive');
  await expect(page.locator('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'archived');
  await listEntry(page, 'all').click();
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Gull survey', 'Puffin census']);

  // Archived again, for Bob's side below; then a reload once more.
  await projectAction(page, 'Puffin census', 'Archive');
  await page.reload();
  await expect(listEntry(page, 'archived')).toContainText('1');

  // Not one request reached Drive for any of it (the reloads signed the fake account out, so no listing either).
  expect(await simRequests(request)).toEqual([]);

  // Bob, a collaborator on the archived project: in his list as it was, shared with him, not archived.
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
