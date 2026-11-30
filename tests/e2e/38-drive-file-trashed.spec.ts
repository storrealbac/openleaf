// e2e 38 (Review Focus 3): the project's Drive file is moved to the trash. The status
// says it is no longer in Drive, the project stays in this browser and editable, and
// "Save as a new file" creates a new Drive file that the project then syncs to.
import { expect, test } from '@playwright/test';
import { cursorBeforeEndDocument, editor, expectPdfText } from './helpers';
import { expectSync, openProject, projectInDrive, regainFocus, saveLabel, saveStatus, simContent, simFiles, simReset, simTrash, syncBanner, useDrive, SYNC_TIMEOUT } from './drive';
import { readZip } from './zip';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('a trashed Drive file: a clear state, the project still works, and it saves again as a new file', async ({ page, request }, testInfo) => {
  const file = await projectInDrive(page, request, 'Drive gone');
  await openProject(page, 'Drive gone');
  await expectSync(page, 'synced');

  await simTrash(request, file.id);
  // The next check finds out (here the one a returning tab makes).
  await regainFocus(page);
  await expect(saveStatus(page)).toHaveAttribute('data-reason', 'remote-gone', { timeout: SYNC_TIMEOUT });
  await expectSync(page, 'error');
  await expect(saveLabel(page)).toHaveText('No longer in Google Drive');
  await expect(syncBanner(page)).toHaveAttribute('data-kind', 'remote-gone');
  await expect(syncBanner(page)).toContainText('no longer in your Google Drive');
  await page.screenshot({ path: testInfo.outputPath('remote-gone.png') });

  // Still editable, saved in this browser and compiled.
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('\\section{Still Here}\n');
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');
  await expectPdfText(page, 'Still Here');
  // Nothing is uploaded to the trashed file, and the state stays until the user acts.
  await expect(saveStatus(page)).toHaveAttribute('data-reason', 'remote-gone');

  await syncBanner(page).getByRole('button', { name: 'Save as a new file', exact: true }).click();
  await expectSync(page, 'synced');
  await expect(syncBanner(page)).toHaveCount(0);
  await expect(saveLabel(page)).toHaveText('Saved to Google Drive');

  const files = await simFiles(request);
  const trashed = files.filter((f) => f.trashed);
  const live = files.filter((f) => !f.trashed);
  expect(trashed.map((f) => f.id)).toEqual([file.id]);
  expect(live).toHaveLength(1);
  const [fresh] = live;
  expect(fresh?.id).not.toBe(file.id);
  expect(fresh?.name).toBe('Drive gone.texproj');
  const main = readZip(await simContent(request, fresh?.id ?? '')).get('main.tex')?.toString('utf8') ?? '';
  expect(main).toContain('\\section{Still Here}');
  await expect(editor(page)).toContainText('\\section{Still Here}');
});
