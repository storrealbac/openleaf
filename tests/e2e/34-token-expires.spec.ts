import { expect, test, type APIRequestContext } from '@playwright/test';
import { cursorBeforeEndDocument, editor, expectPdfText } from './helpers';
import {
  currentRevision,
  expectSync,
  hook,
  openProject,
  projectInDrive,
  saveLabel,
  saveStatus,
  simContent,
  simRejectTokens,
  simReset,
  syncBanner,
  useDrive,
  waitForNewRevision,
  windowsOpened,
  type SimFile,
} from './drive';
import { readZip } from './zip';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

async function mainTexInDrive(request: APIRequestContext, file: SimFile): Promise<string> {
  return readZip(await simContent(request, file.id)).get('main.tex')?.toString('utf8') ?? '';
}

test('an expired token: work goes on, the status asks to sign in, and signing in uploads it all', async ({ page, request }, testInfo) => {
  const file = await projectInDrive(page, request, 'Drive five');
  await openProject(page, 'Drive five');
  await expectSync(page, 'synced');
  const windowsBefore = await windowsOpened(page);

  await hook(page, 'expire');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('Written after the token expired.\n');
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');
  await expectSync(page, 'needs-sign-in');
  await expect(saveLabel(page)).toHaveText('Sign in to save to Drive');
  await expect(syncBanner(page)).toHaveAttribute('data-kind', 'needs-sign-in');
  await expect(syncBanner(page)).toContainText('Your changes are saved in this browser, but not in Google Drive');
  await page.screenshot({ path: testInfo.outputPath('needs-sign-in.png') });

  await page.keyboard.type('And more while signed out.\n');
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');
  await expectPdfText(page, 'And more while signed out.');
  await expectSync(page, 'needs-sign-in');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(saveStatus(page)).toHaveAttribute('data-sync', 'needs-sign-in');
  expect(await windowsOpened(page)).toBe(windowsBefore);
  expect(await mainTexInDrive(request, file)).not.toContain('Written after the token expired.');

  const revision = await currentRevision(request, file.id);
  await syncBanner(page).getByRole('button', { name: 'Sign in', exact: true }).click();
  expect(await windowsOpened(page)).toBe(windowsBefore + 1);
  await expectSync(page, 'synced');
  await expect(syncBanner(page)).toHaveCount(0);
  await waitForNewRevision(request, file.id, revision);
  const inDrive = await mainTexInDrive(request, file);
  expect(inDrive).toContain('Written after the token expired.');
  expect(inDrive).toContain('And more while signed out.');
  await expect(editor(page)).toContainText('And more while signed out.');
});

test('a token Google rejects while the account looks signed in also asks to sign in', async ({ page, request }) => {
  const file = await projectInDrive(page, request, 'Drive six');
  await openProject(page, 'Drive six');
  await expectSync(page, 'synced');

  await simRejectTokens(request, true);
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('Written while Google refuses the token.\n');
  await expectSync(page, 'needs-sign-in');
  await expect(syncBanner(page)).toHaveAttribute('data-kind', 'needs-sign-in');
  expect(await page.evaluate(() => window.__driveTest?.authState())).toBe('signed-in');

  await simRejectTokens(request, false);
  const revision = await currentRevision(request, file.id);
  await syncBanner(page).getByRole('button', { name: 'Sign in', exact: true }).click();
  await expectSync(page, 'synced');
  await waitForNewRevision(request, file.id, revision);
  expect(await mainTexInDrive(request, file)).toContain('Written while Google refuses the token.');
});
