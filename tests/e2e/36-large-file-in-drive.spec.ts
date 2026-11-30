// e2e 36 (Review Focus 4): a project with a 12 MB image saves to Drive through the
// resumable upload (the file is over 5 MB), and a second device opens it with the
// image byte for byte.
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createProject, expectOutcome } from './helpers';
import { exportFiles } from './actions';
import { openFromDrive, saveToDrive, secondDevice, signIn, simRequests, simReset, useDrive, waitForOneFile, SYNC_TIMEOUT } from './drive';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('a project with a 12 MB image goes to Drive resumably and comes back byte for byte', async ({ page, request, browser }, testInfo) => {
  // A PNG signature followed by noise: big and incompressible, so the project file is over 12 MB.
  const image = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(12 * 1024 * 1024)]);
  await createProject(page, 'Drive big');
  await page.getByTestId('upload-files-input').setInputFiles({ name: 'figure.png', mimeType: 'image/png', buffer: image });
  await expect(page.getByRole('navigation', { name: 'Project files' }).getByRole('button', { name: 'figure.png', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved', { timeout: 60_000 });

  await page.goto('/projects');
  await signIn(page);
  await saveToDrive(page, 'Drive big');
  const file = await waitForOneFile(request, 'Drive big.texproj');
  expect(file.size).toBeGreaterThan(image.length);

  // Over 5 MB: created through a resumable session, never as one multipart request.
  const requests = await simRequests(request);
  const creates = requests.filter((r) => r.method === 'POST' && r.path === '/upload/drive/v3/files');
  expect(creates.map((r) => r.uploadType)).toEqual(['resumable']);
  expect(requests.some((r) => r.session && r.status >= 200 && r.status < 300)).toBe(true);
  expect(requests.some((r) => r.uploadType === 'multipart')).toBe(false);
  // One engine at a time: device A is done.
  await page.close();

  const b = await secondDevice(browser, testInfo);
  try {
    await openFromDrive(b.page, 'Drive big');
    await expectOutcome(b.page, 'ok');
    await expect(b.page.getByRole('navigation', { name: 'Project files' }).getByRole('button', { name: 'figure.png', exact: true })).toBeVisible({ timeout: SYNC_TIMEOUT });
    const files = await exportFiles(b.page);
    const exported = files.get('figure.png');
    expect(exported?.length).toBe(image.length);
    expect(Buffer.compare(exported ?? Buffer.alloc(0), image)).toBe(0);
  } finally {
    await b.context.close();
  }
});
