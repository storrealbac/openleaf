import { expect, test } from '@playwright/test';
import { createProject, expectOutcome } from './helpers';
import { accountControl, projectList, expectSync, saveLabel, saveStatus, saveToDrive, signIn, simRequests, simReset, useDrive, waitForOneFile, windowsOpened } from './drive';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('a project saved to Drive is one .texproj file, and the status says so', async ({ page, request }, testInfo) => {
  await createProject(page, 'Drive one');
  await expect(saveStatus(page)).toHaveAttribute('data-sync', 'local-only');
  await expect(saveLabel(page)).toHaveText('Saved in this browser');

  await page.goto('/projects');
  await expect(accountControl(page)).toHaveAttribute('data-status', 'signed-out');
  await expect(projectList(page)).toHaveAttribute('data-status', 'signed-out');
  expect(await windowsOpened(page)).toBe(0);
  expect(await simRequests(request)).toEqual([]);

  await signIn(page);
  expect(await windowsOpened(page)).toBe(1);
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await saveToDrive(page, 'Drive one');

  const file = await waitForOneFile(request, 'Drive one.texproj');
  expect(file.mimeType).toBe('application/vnd.texproj+zip');
  expect(file.appProperties).toEqual({ kind: 'texproj', format: '1' });
  expect(file.size).toBeGreaterThan(0);
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await expect(projectList(page).getByRole('button', { name: 'Open Drive one from Google Drive', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('projects-with-drive.png'), fullPage: true });

  await page.getByRole('link', { name: 'Open Drive one', exact: true }).click();
  await expectOutcome(page, 'ok');
  await expectSync(page, 'synced');
  await expect(saveLabel(page)).toHaveText('Saved to Google Drive');
  await waitForOneFile(request, 'Drive one.texproj');
  await page.screenshot({ path: testInfo.outputPath('workspace-synced.png') });
});
