// e2e 35: Drive cannot be reached. The status says offline, editing and saving in
// this browser go on, and when Drive is back the change is uploaded by the retry
// (5 s after the failure), with no action from the user.
import { expect, test, type APIRequestContext } from '@playwright/test';
import { cursorBeforeEndDocument, editor } from './helpers';
import {
  currentRevision,
  expectSync,
  openProject,
  projectInDrive,
  saveLabel,
  saveStatus,
  simContent,
  simDown,
  simReset,
  useDrive,
  waitForNewRevision,
  type SimFile,
} from './drive';
import { readZip } from './zip';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test.afterEach(async ({ request }) => {
  await simDown(request, false);
});

async function mainTexInDrive(request: APIRequestContext, file: SimFile): Promise<string> {
  return readZip(await simContent(request, file.id)).get('main.tex')?.toString('utf8') ?? '';
}

test('with Drive down the status says offline, and the change is uploaded when it is back', async ({ page, request }, testInfo) => {
  const file = await projectInDrive(page, request, 'Drive seven');
  await openProject(page, 'Drive seven');
  await expectSync(page, 'synced');
  const revision = await currentRevision(request, file.id);

  await simDown(request, true);
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('Typed while Drive was down.\n');
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');
  await expectSync(page, 'offline');
  await expect(saveLabel(page)).toHaveText('Offline');
  // The longer reason is in the status for screen readers, and in its tooltip.
  await expect(saveStatus(page)).toContainText('Your changes are saved in this browser');
  await saveStatus(page).hover();
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText('Google Drive cannot be reached.');
  await page.screenshot({ path: testInfo.outputPath('offline.png') });
  // Editing goes on.
  await page.keyboard.type('And still typing.\n');
  await expect(editor(page)).toContainText('And still typing.');
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');
  expect(await currentRevision(request, file.id)).toBe(revision);

  // Back: a retry uploads it. Retries come 5 s, 15 s, then 60 s after each failure, so on a
  // slow machine the one that succeeds may be the 60 s one.
  await simDown(request, false);
  await waitForNewRevision(request, file.id, revision, 100_000);
  await expectSync(page, 'synced');
  const inDrive = await mainTexInDrive(request, file);
  expect(inDrive).toContain('Typed while Drive was down.');
  expect(inDrive).toContain('And still typing.');
});
