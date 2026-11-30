// e2e 30: sign in, save a project to Google Drive: the simulator holds one .texproj
// file with the plan's MIME type and appProperties, and the workspace's status says
// the project is saved to Drive (not just in this browser).
import { expect, test } from '@playwright/test';
import { createProject, expectOutcome } from './helpers';
import { accountControl, driveSection, expectSync, saveLabel, saveStatus, saveToDrive, signIn, simRequests, simReset, useDrive, waitForOneFile, windowsOpened } from './drive';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('a project saved to Drive is one .texproj file, and the status says so', async ({ page, request }, testInfo) => {
  await createProject(page, 'Drive one');
  // A local project with Drive configured: saved in this browser, nothing more.
  await expect(saveStatus(page)).toHaveAttribute('data-sync', 'local-only');
  await expect(saveLabel(page)).toHaveText('Saved in this browser');

  await page.goto('/projects');
  // Signed out: the Drive section asks to sign in, and the app asked Drive nothing.
  await expect(accountControl(page)).toHaveAttribute('data-status', 'signed-out');
  await expect(driveSection(page)).toHaveAttribute('data-status', 'signed-out');
  expect(await windowsOpened(page)).toBe(0);
  expect(await simRequests(request)).toEqual([]);

  await signIn(page);
  expect(await windowsOpened(page)).toBe(1);
  await expect(driveSection(page)).toHaveAttribute('data-status', 'ready');
  await saveToDrive(page, 'Drive one');

  const file = await waitForOneFile(request, 'Drive one.texproj');
  expect(file.mimeType).toBe('application/vnd.texproj+zip');
  expect(file.appProperties).toEqual({ kind: 'texproj', format: '1' });
  expect(file.size).toBeGreaterThan(0);
  // A project already on this device is not offered again under "In your Google Drive".
  await expect(driveSection(page)).toHaveAttribute('data-status', 'ready');
  await expect(driveSection(page).getByRole('button', { name: 'Open Drive one from Google Drive', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('projects-with-drive.png'), fullPage: true });

  await page.getByRole('link', { name: 'Open Drive one', exact: true }).click();
  await expectOutcome(page, 'ok');
  await expectSync(page, 'synced');
  await expect(saveLabel(page)).toHaveText('Saved to Google Drive');
  // Still one file: opening the project did not create another.
  await waitForOneFile(request, 'Drive one.texproj');
  await page.screenshot({ path: testInfo.outputPath('workspace-synced.png') });
});
