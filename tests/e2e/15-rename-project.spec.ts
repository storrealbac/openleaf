// e2e 15: rename a project from the editor's top bar and from the project list; the
// new name survives a reload.
import { expect, test } from '@playwright/test';
import { createProject } from './helpers';

test('a renamed project keeps its name after a reload', async ({ page }) => {
  await createProject(page, 'Old name');

  // In the editor: click the name, type, Enter.
  await page.getByRole('button', { name: 'Old name' }).click();
  const input = page.getByRole('textbox', { name: 'Project name' });
  await input.fill('Renamed in the editor');
  await input.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed in the editor');
  await expect(page).toHaveTitle(/^Renamed in the editor · /);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed in the editor');

  // From the project list.
  await page.goto('/projects');
  await page.getByRole('button', { name: 'Actions for Renamed in the editor' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename project' });
  await dialog.getByLabel('Project name').fill('Renamed in the list');
  await dialog.getByRole('button', { name: 'Rename' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('link', { name: 'Open Renamed in the list' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('link', { name: 'Open Renamed in the list' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Renamed in the editor' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Open Renamed in the list' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed in the list');
});
