import { expect, test } from '@playwright/test';
import { BOB } from './collab';
import { asPerson, clearSimRequests, importProject, listEntry, projectAction, shareInDrive } from './dashboard';
import { openFromDrive, projectList, projectRow, saveToDrive, signIn, simFiles, simRequests, simReset, useDrive, waitForOneFile } from './drive';
import { expectOutcome } from './helpers';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('Leave sends nothing to Drive; Delete moves the owner’s file to Drive’s trash', async ({ page, request, browser }, testInfo) => {
  await page.goto('/projects');
  await importProject(page, 'Kittiwake ledges');
  await signIn(page);
  await saveToDrive(page, 'Kittiwake ledges');
  const file = await waitForOneFile(request, 'Kittiwake ledges.texproj');
  await shareInDrive(request, file.id, BOB);

  const bob = await asPerson(browser, testInfo, BOB);
  try {
    await openFromDrive(bob.page, 'Kittiwake ledges');
    await expectOutcome(bob.page, 'ok');
    await bob.page.getByRole('link', { name: 'Back to projects' }).click();
    await expect(projectList(bob.page)).toHaveAttribute('data-status', 'ready');
    await expect(projectRow(bob.page, 'Kittiwake ledges')).toHaveAttribute('data-remote', 'linked');
    await expect(projectRow(bob.page, 'Kittiwake ledges')).toContainText('Ada Lovelace');
    await clearSimRequests(request);

    await projectAction(bob.page, 'Kittiwake ledges', 'Move to trash');
    await listEntry(bob.page, 'trashed').click();
    await projectAction(bob.page, 'Kittiwake ledges', 'Leave');
    const leave = bob.page.getByRole('alertdialog', { name: 'Leave Kittiwake ledges?', exact: true });
    await expect(leave).toContainText('Nothing changes for its owner');
    await bob.page.screenshot({ path: testInfo.outputPath('leave.png') });
    await leave.getByRole('button', { name: 'Leave', exact: true }).click();
    await expect(leave).toBeHidden();
    await expect(projectRow(bob.page, 'Kittiwake ledges')).toHaveCount(0);
    await expect(bob.page.locator('[data-slot="first-visit"]')).toBeVisible();
    expect(await simRequests(request)).toEqual([]);
    expect((await simFiles(request)).find((f) => f.id === file.id)?.trashed).toBe(false);
    await bob.page.reload();
    await expect(bob.page.locator('[data-slot="first-visit"]')).toBeVisible();
  } finally {
    await bob.context.close();
  }

  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await clearSimRequests(request);
  await projectAction(page, 'Kittiwake ledges', 'Move to trash');
  await listEntry(page, 'trashed').click();
  await projectAction(page, 'Kittiwake ledges', 'Delete');
  const remove = page.getByRole('alertdialog', { name: 'Delete Kittiwake ledges?', exact: true });
  await expect(remove).toContainText('Google Drive’s trash, where Drive keeps it for 30 days');
  await page.screenshot({ path: testInfo.outputPath('delete.png') });
  await remove.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(remove).toBeHidden();
  await expect(projectRow(page, 'Kittiwake ledges')).toHaveCount(0);
  await expect(page.locator('[data-slot="first-visit"]')).toBeVisible();

  await expect.poll(async () => (await simFiles(request)).find((f) => f.id === file.id)?.trashed).toBe(true);
  const requests = await simRequests(request);
  expect(requests.filter((r) => r.method === 'DELETE')).toEqual([]);
  expect(requests.filter((r) => r.method === 'PATCH' && r.path.includes(file.id))).toHaveLength(1);

  await page.reload();
  await expect(page.locator('[data-slot="first-visit"]')).toBeVisible();
});
