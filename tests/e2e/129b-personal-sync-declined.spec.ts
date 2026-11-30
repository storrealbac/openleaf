// e2e 129b (M4g, Task 6): an account that declines the one more permission (drive.appdata).
// Signed out, the switch asks to sign in first and opens nothing. Signed in, turning it on asks
// Google once; declined, the switch says so in both places, everything keeps working on the
// device (a tag, the archive), nothing asks again by itself, "Try again" asks once more, and
// the simulator's log shows not one request to the app's hidden folder.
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
  // This context is Bob (bob-token-N), on the simulator.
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

  // Signed out: the switch is off, disabled, and says that signing in comes first. No window opened.
  const part = dashboardSync(page);
  await expectSyncStatus(part, 'needs-sign-in');
  await expect(syncSwitch(part)).toHaveAttribute('aria-checked', 'false');
  await expect(syncSwitch(part)).toBeDisabled();
  expect(await scopeWindows(page)).toBe(0);

  await page.getByRole('banner').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await expectSignedInAs(page, BOB);
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await expectSyncStatus(part, 'off');
  // Signing in alone asks for nothing more.
  expect(await scopeWindows(page)).toBe(0);
  await clearSimRequests(request);

  // Turned on: Google asks once; Bob declines.
  await syncSwitch(part).click();
  await expectSyncStatus(part, 'declined');
  await expect(syncSwitch(part)).toHaveAttribute('aria-checked', 'false');
  await expect(part.locator('[data-slot="personal-sync-status"]')).toHaveText(
    'The permission was not given. Everything keeps working on this device; only the sync is off.',
  );
  await expect(part.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  expect(await scopeWindows(page)).toBe(1);
  await page.screenshot({ path: testInfo.outputPath('declined.png') });

  // Everything keeps working on this device: a tag, put on the project, and the archive.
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
  // Still declined; the changes asked nothing of Google.
  await expectSyncStatus(part, 'declined');
  expect(await scopeWindows(page)).toBe(1);

  // "Try again" asks once more; declined again.
  await part.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect.poll(() => scopeWindows(page)).toBe(2);
  await expectSyncStatus(part, 'declined');

  // The editor settings say the same, beside "My words", and the project opens and compiles as ever.
  await listEntry(page, 'archived').click();
  await openProject(page, 'Gannet log');
  const settings = await openEditorSettings(page);
  await expectSyncStatus(editorSync(settings), 'declined');
  await expect(syncSwitch(editorSync(settings))).toHaveAttribute('aria-checked', 'false');
  await closeEditorSettings(page);

  // Not one request reached the hidden folder, and it holds nothing.
  const requests = await simRequests(request);
  expect(requests.filter((r) => (r.spaces ?? '').includes('appDataFolder'))).toEqual([]);
  expect(requests.filter((r) => r.path.startsWith('/upload/'))).toEqual([]);
  expect(await appDataFiles(request, BOB.email)).toEqual([]);
});
