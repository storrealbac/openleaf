// e2e 125: the three sorts in both directions (name without regard to case; owner:
// yours first, then by the owner's name, ties by last change; last change), each
// header saying its state with aria-sort; "Your projects" and "Shared with you" split
// by owner, with the owner's name shown.
import { expect, test, type Page } from '@playwright/test';
import { CY, BOB } from './collab';
import { giveTo, importProject, listEntry, rowNames } from './dashboard';
import { hook, projectList, projectRow, saveToDrive, signIn, simFiles, simReset, useDrive } from './drive';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

async function sortBy(page: Page, column: 'Name' | 'Owner' | 'Last change', direction: 'ascending' | 'descending'): Promise<void> {
  const header = page.getByRole('columnheader', { name: column, exact: true });
  for (let i = 0; i < 2 && (await header.getAttribute('aria-sort')) !== direction; i++) {
    await header.getByRole('button', { name: column, exact: true }).click();
  }
  await expect(header).toHaveAttribute('aria-sort', direction);
}

test('three sorts both ways; yours and shared with you split by owner', async ({ page, request }, testInfo) => {
  // Mine first, in time order, then the two that will be other people's: so their last
  // change is the newest whether or not a change of owner touches it.
  await page.goto('/projects');
  for (const name of ['Alpha', 'delta', 'beta', 'Gamma']) await importProject(page, name);
  await signIn(page);
  for (const name of ['Alpha', 'delta', 'beta', 'Gamma']) await saveToDrive(page, name);
  await expect.poll(async () => (await simFiles(request)).length).toBe(4);
  const files = await simFiles(request);
  const id = (name: string) => files.find((f) => f.name === `${name}.texproj`)?.id ?? '';
  await giveTo(request, id('beta'), BOB);
  await giveTo(request, id('Gamma'), CY);
  // A new sign-in lists Drive again, with the new owners.
  await hook(page, 'revoke');
  await expect(projectList(page)).toHaveAttribute('data-status', 'signed-out');
  await signIn(page);
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await expect(projectRow(page, 'beta')).toContainText('Bob Babbage');
  await expect(projectRow(page, 'Gamma')).toContainText('Cy Young');
  await expect(projectRow(page, 'Alpha')).toContainText('You');

  // The default: last change, newest first.
  await expect(page.getByRole('columnheader', { name: 'Last change', exact: true })).toHaveAttribute('aria-sort', 'descending');
  await expect(page.getByRole('columnheader', { name: 'Name', exact: true })).toHaveAttribute('aria-sort', 'none');
  await expect.poll(async () => rowNames(page)).toEqual(['Gamma', 'beta', 'delta', 'Alpha']);
  await sortBy(page, 'Last change', 'ascending');
  await expect.poll(async () => rowNames(page)).toEqual(['Alpha', 'delta', 'beta', 'Gamma']);

  // Name, without regard to case.
  await sortBy(page, 'Name', 'ascending');
  await expect.poll(async () => rowNames(page)).toEqual(['Alpha', 'beta', 'delta', 'Gamma']);
  await expect(page.getByRole('columnheader', { name: 'Last change', exact: true })).toHaveAttribute('aria-sort', 'none');
  await sortBy(page, 'Name', 'descending');
  await expect.poll(async () => rowNames(page)).toEqual(['Gamma', 'delta', 'beta', 'Alpha']);

  // Owner: yours first (ties: newest first), then Bob Babbage, then Cy Young; reversed, the others first.
  await sortBy(page, 'Owner', 'ascending');
  await expect.poll(async () => rowNames(page)).toEqual(['delta', 'Alpha', 'beta', 'Gamma']);
  await page.screenshot({ path: testInfo.outputPath('by-owner.png') });
  await sortBy(page, 'Owner', 'descending');
  await expect.poll(async () => rowNames(page)).toEqual(['Gamma', 'beta', 'delta', 'Alpha']);

  // The lists split by owner; the sort holds in each.
  await listEntry(page, 'owned').click();
  await sortBy(page, 'Name', 'ascending');
  await expect.poll(async () => rowNames(page)).toEqual(['Alpha', 'delta']);
  await listEntry(page, 'shared').click();
  await expect.poll(async () => rowNames(page)).toEqual(['beta', 'Gamma']);
  await expect(projectRow(page, 'beta')).toContainText('Bob Babbage');
  await expect(projectRow(page, 'Gamma')).toContainText('Cy Young');
  await expect(listEntry(page, 'owned')).toContainText('2');
  await expect(listEntry(page, 'shared')).toContainText('2');
});
