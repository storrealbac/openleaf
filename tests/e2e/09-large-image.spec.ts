// e2e 9: upload a 20 MB image, reload, export: the image is byte-identical.
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bytesOf, createProject, expectOutcome } from './helpers';
import { readZip } from './zip';

test('a 20 MB image is saved, restored after reload and exported byte for byte', async ({ page }) => {
  // A PNG signature followed by noise: big and incompressible.
  const image = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(20 * 1024 * 1024)]);
  await createProject(page, 'Image test');
  await page.getByTestId('upload-files-input').setInputFiles({ name: 'figure.png', mimeType: 'image/png', buffer: image });
  await expect(page.getByRole('navigation', { name: 'Project files' }).getByRole('button', { name: 'figure.png', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved', { timeout: 60_000 });

  await page.reload();
  await expectOutcome(page, 'ok');
  await expect(page.getByRole('navigation', { name: 'Project files' }).getByRole('button', { name: 'figure.png', exact: true })).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export zip' }).click()]);
  const entries = readZip(await bytesOf(download));
  const exported = entries.get('figure.png');
  expect(exported?.length).toBe(image.length);
  expect(Buffer.compare(exported ?? Buffer.alloc(0), image)).toBe(0);
});
