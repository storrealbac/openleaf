import { expect, test } from '@playwright/test';
import { BOB } from './collab';
import {
  asPerson,
  createTag,
  importProject,
  listHeading,
  rowNames,
  selectRows,
  selectionBar,
  shareInDrive,
  sideList,
  tagEntry,
} from './dashboard';
import { projectList, projectRow, saveToDrive, signIn, simReset, useDrive, waitForOneFile } from './drive';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

const sorted = (names: string[]): string[] => [...names].sort();
const BLUE = 'rgb(90, 143, 224)';

test('a tag on two projects: filter, rename, recolour, reload, delete; another account sees none', async ({ page, request, browser }, testInfo) => {
  await page.goto('/projects');
  await importProject(page, 'Heron chapter');
  await importProject(page, 'Tern chapter');
  await importProject(page, 'Untagged notes');
  await signIn(page);
  await saveToDrive(page, 'Heron chapter');
  const file = await waitForOneFile(request, 'Heron chapter.texproj');

  await createTag(page, 'Thesis');
  await selectRows(page, ['Heron chapter', 'Tern chapter']);
  await selectionBar(page).getByRole('button', { name: 'Tags', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Thesis' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Thesis' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(projectRow(page, 'Heron chapter').locator('[data-slot="row-tags"]')).toContainText('Thesis');
  await expect(projectRow(page, 'Tern chapter').locator('[data-slot="row-tags"]')).toContainText('Thesis');
  await expect(projectRow(page, 'Untagged notes').locator('[data-slot="row-tags"]')).toHaveCount(0);
  await expect(tagEntry(page, 'Thesis')).toHaveAccessibleName(/^Thesis\s*2$/);

  await tagEntry(page, 'Thesis').click();
  await expect(listHeading(page)).toHaveText('Thesis');
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Heron chapter', 'Tern chapter']);
  await sideList(page).getByRole('button', { name: /^No tag\s*\d+$/ }).click();
  await expect.poll(async () => rowNames(page)).toEqual(['Untagged notes']);
  await sideList(page).getByRole('button', { name: /^All projects\s*\d+$/ }).click();
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Heron chapter', 'Tern chapter', 'Untagged notes']);

  await sideList(page).getByRole('button', { name: 'New tag', exact: true }).click();
  const fresh = page.getByRole('dialog', { name: 'New tag', exact: true });
  await fresh.getByLabel('Tag name', { exact: true }).fill('  THESIS ');
  await fresh.getByRole('button', { name: 'Create tag', exact: true }).click();
  await expect(fresh.getByRole('alert')).toContainText('There is already a tag named THESIS.');
  await page.keyboard.press('Escape');
  await expect(fresh).toBeHidden();

  await sideList(page).getByRole('button', { name: 'Options for the tag Thesis', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit the tag Thesis', exact: true });
  await edit.getByLabel('Tag name', { exact: true }).fill('Dissertation');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(tagEntry(page, 'Dissertation')).toHaveAccessibleName(/^Dissertation\s*2$/);
  await expect(projectRow(page, 'Heron chapter').locator('[data-slot="row-tags"]')).toContainText('Dissertation');

  await sideList(page).getByRole('button', { name: 'Options for the tag Dissertation', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Change color', exact: true }).click();
  const colour = page.getByRole('dialog', { name: 'Edit the tag Dissertation', exact: true });
  await colour.getByRole('radio', { name: 'Blue', exact: true }).check();
  await colour.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(colour).toBeHidden();
  await expect(tagEntry(page, 'Dissertation').locator('span[aria-hidden]').first()).toHaveCSS('background-color', BLUE);
  await page.screenshot({ path: testInfo.outputPath('tagged.png') });

  await page.reload();
  await expect(tagEntry(page, 'Dissertation')).toHaveAccessibleName(/^Dissertation\s*2$/);
  await tagEntry(page, 'Dissertation').click();
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Heron chapter', 'Tern chapter']);

  await shareInDrive(request, file.id, BOB);
  const bob = await asPerson(browser, testInfo, BOB);
  try {
    await expect(projectList(bob.page)).toHaveAttribute('data-status', 'ready');
    await expect(bob.page.getByRole('button', { name: 'Open Heron chapter from Google Drive', exact: true })).toBeVisible();
    await expect(sideList(bob.page).locator('[data-tag]')).toHaveCount(0);
    await expect(projectRow(bob.page, 'Heron chapter').locator('[data-slot="row-tags"]')).toHaveCount(0);
    await bob.page.screenshot({ path: testInfo.outputPath('bob-sees-no-tag.png') });
  } finally {
    await bob.context.close();
  }

  await sideList(page).getByRole('button', { name: 'Options for the tag Dissertation', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete tag', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete the tag Dissertation?', exact: true });
  await expect(confirm).toContainText('2 projects carry it.');
  await confirm.getByRole('button', { name: 'Delete the tag', exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(tagEntry(page, 'Dissertation')).toHaveCount(0);
  await expect(listHeading(page)).toHaveText('All projects');
  await expect.poll(async () => sorted(await rowNames(page))).toEqual(['Heron chapter', 'Tern chapter', 'Untagged notes']);
  await page.reload();
  await expect(sideList(page).locator('[data-tag]:not([data-tag=""])')).toHaveCount(0);
});
