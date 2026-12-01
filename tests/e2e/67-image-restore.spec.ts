import { expect, test, type Page } from '@playwright/test';
import { dropFiles, exportFiles, fileRow, treeSection } from './actions';
import { saveStatus } from './drive';
import { createProject, expectOutcome } from './helpers';
import { closeHistory, nameFromEditor, namedItems, openHistory, restoreSelectedVersion, selectVersion, versionNamed, versionWithId } from './history';

const png = (seed: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed, seed + 1, seed + 2, seed + 3]);
const FIRST = png(1);
const SECOND = png(20);
const THIRD = png(40);

async function dropFigure(page: Page, bytes: Uint8Array, replace: boolean): Promise<void> {
  await dropFiles(treeSection(page), [{ name: 'figure.png', bytes, type: 'image/png' }]);
  if (replace) {
    const ask = page.getByRole('alertdialog', { name: 'Replace figure.png?' });
    await ask.getByRole('button', { name: 'Replace' }).click();
    await expect(ask).toBeHidden();
  }
  await expect(page.getByText('1 file added.').last()).toBeVisible();
  await expect(fileRow(page, 'figure.png')).toBeVisible();
}

const figureBytes = async (page: Page) => (await exportFiles(page)).get('figure.png') ?? Buffer.alloc(0);

test('an image replaced since an unnamed version is skipped and reported; from a named version it is restored', async ({ page }, testInfo) => {
  await createProject(page, 'Image history');
  await dropFigure(page, FIRST, false);
  await nameFromEditor(page, 'First figure');
  await dropFigure(page, SECOND, true);
  await nameFromEditor(page, 'Second figure');
  await dropFigure(page, THIRD, true);

  let view = await openHistory(page);
  const first = versionNamed(view, 'First figure');
  const firstId = await first.getAttribute('data-version-id');
  if (!firstId) throw new Error('no version id');
  await selectVersion(first);
  await view.getByRole('button', { name: 'Remove the name', exact: true }).click();
  await expect(versionWithId(view, firstId)).not.toHaveAttribute('data-label');
  await expect(namedItems(view)).toHaveCount(1);
  await closeHistory(page);
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');

  await page.reload();
  await expectOutcome(page, 'ok');

  view = await openHistory(page);
  await selectVersion(versionWithId(view, firstId));
  const skipped = await restoreSelectedVersion(page);
  await expect(skipped).toHaveAttribute('data-skipped', '1');
  await expect(skipped).toContainText('These files were left as they are, because this device does not have their content from that version:');
  await expect(skipped.locator('[data-slot="history-skipped"] li')).toHaveText(['figure.png']);
  await page.screenshot({ path: testInfo.outputPath('skipped.png') });
  await closeHistory(page);
  expect(Buffer.compare(await figureBytes(page), Buffer.from(THIRD))).toBe(0);

  view = await openHistory(page);
  await selectVersion(versionNamed(view, 'Second figure'));
  const restored = await restoreSelectedVersion(page);
  await expect(restored).toHaveAttribute('data-skipped', '0');
  await closeHistory(page);
  expect(Buffer.compare(await figureBytes(page), Buffer.from(SECOND))).toBe(0);
});
