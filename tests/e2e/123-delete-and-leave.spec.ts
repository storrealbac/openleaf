// e2e 123 (Review Focus 3): from the trash list, a collaborator's "Leave" takes the
// project off their device and sends nothing to Drive; the owner's "Delete" moves the
// Drive file to Drive's trash (never a delete for good) and takes the project off the
// device.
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
  // Ada's project, in her Drive, shared with Bob.
  await page.goto('/projects');
  await importProject(page, 'Kittiwake ledges');
  await signIn(page);
  await saveToDrive(page, 'Kittiwake ledges');
  const file = await waitForOneFile(request, 'Kittiwake ledges.texproj');
  await shareInDrive(request, file.id, BOB);

  const bob = await asPerson(browser, testInfo, BOB);
  try {
    // Bob opens it, so it is on his device too, then comes back to his list (still signed in).
    await openFromDrive(bob.page, 'Kittiwake ledges');
    await expectOutcome(bob.page, 'ok');
    await bob.page.getByRole('link', { name: 'Back to projects' }).click();
    await expect(projectList(bob.page)).toHaveAttribute('data-status', 'ready');
    await expect(projectRow(bob.page, 'Kittiwake ledges')).toHaveAttribute('data-remote', 'linked');
    await expect(projectRow(bob.page, 'Kittiwake ledges')).toContainText('Ada Lovelace');
    await clearSimRequests(request);

    // To his trash, then "Leave": the confirmation says nothing changes for the owner.
    await projectAction(bob.page, 'Kittiwake ledges', 'Move to trash');
    await listEntry(bob.page, 'trashed').click();
    await projectAction(bob.page, 'Kittiwake ledges', 'Leave');
    const leave = bob.page.getByRole('alertdialog', { name: 'Leave Kittiwake ledges?', exact: true });
    await expect(leave).toContainText('Nothing changes for its owner');
    await bob.page.screenshot({ path: testInfo.outputPath('leave.png') });
    await leave.getByRole('button', { name: 'Leave', exact: true }).click();
    await expect(leave).toBeHidden();
    await expect(projectRow(bob.page, 'Kittiwake ledges')).toHaveCount(0);
    // It was his only project: the list is empty again.
    await expect(bob.page.locator('[data-slot="first-visit"]')).toBeVisible();
    // Nothing went to Drive, and the file is as it was.
    expect(await simRequests(request)).toEqual([]);
    expect((await simFiles(request)).find((f) => f.id === file.id)?.trashed).toBe(false);
    // Off his device: after a reload (signed out, so this browser's projects only) it is not listed.
    await bob.page.reload();
    await expect(bob.page.locator('[data-slot="first-visit"]')).toBeVisible();
  } finally {
    await bob.context.close();
  }

  // Ada, the owner: to her trash, then "Delete": the confirmation says where the file goes.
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

  // The move to Drive's trash (files.update), never a delete for good.
  await expect.poll(async () => (await simFiles(request)).find((f) => f.id === file.id)?.trashed).toBe(true);
  const requests = await simRequests(request);
  expect(requests.filter((r) => r.method === 'DELETE')).toEqual([]);
  expect(requests.filter((r) => r.method === 'PATCH' && r.path.includes(file.id))).toHaveLength(1);

  // Off her device too: after a reload it is in no list.
  await page.reload();
  await expect(page.locator('[data-slot="first-visit"]')).toBeVisible();
});
