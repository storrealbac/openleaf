import { expect, test } from '@playwright/test';
import { BOB, expectSignedInAs } from './collab';
import { clearSimRequests, createTag, importProject, listEntry, projectAction, selectRows, selectionBar, tagEntry } from './dashboard';
import { SIM, openProject, projectList, projectRow, simRequests, simReset } from './drive';
import { closeEditorSettings, openEditorSettings } from './editor-aids';
import { appDataFiles, dashboardSync, editorSync, expectSyncStatus, scopeWindows, simDeclines, syncSwitch } from './personal-sync';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Gannets dive for fish.
\end{document}
`;

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await context.addInitScript(
    ({ sim, account }) => {
      window.__driveSimulator = sim;
      window.__driveAccount = account;
    },
    { sim: SIM, account: { email: BOB.email, name: BOB.name, tokenPrefix: BOB.tokenPrefix } },
  );
});

test('a declined permission: everything keeps working here, the switch says so, nothing reaches the hidden folder', async ({ page, request }, testInfo) => {
  await simDeclines(request, BOB.email);
  await page.goto('/projects');
  await importProject(page, 'Gannet log', MAIN);

  const part = dashboardSync(page);
  await expectSyncStatus(part, 'needs-sign-in');
  await expect(syncSwitch(part)).toHaveAttribute('aria-checked', 'false');
  await expect(syncSwitch(part)).toBeDisabled();
  expect(await scopeWindows(page)).toBe(0);

  await page.getByRole('banner').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await expectSignedInAs(page, BOB);
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await expectSyncStatus(part, 'off');
  expect(await scopeWindows(page)).toBe(0);
  await clearSimRequests(request);

  await syncSwitch(part).click();
  await expectSyncStatus(part, 'declined');
  await expect(syncSwitch(part)).toHaveAttribute('aria-checked', 'false');
  await expect(part.locator('[data-slot="personal-sync-status"]')).toHaveText(
    'The permission was not given. Everything keeps working on this device; only the sync is off.',
  );
  await expect(part.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  expect(await scopeWindows(page)).toBe(1);
  await page.screenshot({ path: testInfo.outputPath('declined.png') });

  await createTag(page, 'Field work');
  await selectRows(page, ['Gannet log']);
  await selectionBar(page).getByRole('button', { name: 'Tags', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Field work' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Field work' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('checkbox', { name: 'Select Gannet log', exact: true }).uncheck();
  await expect(projectRow(page, 'Gannet log').locator('[data-slot="row-tags"]')).toContainText('Field work');
  await projectAction(page, 'Gannet log', 'Archive');
  await expect(listEntry(page, 'archived')).toContainText('1');
  await expect(tagEntry(page, 'Field work')).toBeVisible();
  await expectSyncStatus(part, 'declined');
  expect(await scopeWindows(page)).toBe(1);

  await part.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect.poll(() => scopeWindows(page)).toBe(2);
  await expectSyncStatus(part, 'declined');

  await listEntry(page, 'archived').click();
  await openProject(page, 'Gannet log');
  const settings = await openEditorSettings(page);
  await expectSyncStatus(editorSync(settings), 'declined');
  await expect(syncSwitch(editorSync(settings))).toHaveAttribute('aria-checked', 'false');
  await closeEditorSettings(page);

  const requests = await simRequests(request);
  expect(requests.filter((r) => (r.spaces ?? '').includes('appDataFolder'))).toEqual([]);
  expect(requests.filter((r) => r.path.startsWith('/upload/'))).toEqual([]);
  expect(await appDataFiles(request, BOB.email)).toEqual([]);
});
