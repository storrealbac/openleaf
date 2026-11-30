// e2e 129c (M4g, Task 6): two browsers of one account change the same tag while Drive cannot be
// reached: A renames it, B recolours it. Each says it is offline and loses nothing; once Drive is
// back, each syncs again by itself (PERSONAL_SYNC_RETRY_MS, 30 s after its failed sync), and one
// more sync each (a sign-in) brings both changes everywhere: the tag has A's name and B's colour.
import { expect, test } from '@playwright/test';
import { createTag, importProject, selectRows, selectionBar, sideList, tagEntry } from './dashboard';
import { projectList, projectRow, saveToDrive, secondDevice, signIn, simDown, simReset, useDrive, waitForOneFile } from './drive';
import { dashboardSync, expectSyncStatus, signInAgainAndSync, tagNames, turnOnInDashboard, waitForDoc } from './personal-sync';

const ADA = 'ada@example.test';
/** #5a8fe0, TAG_COLORS' blue. */
const BLUE_HEX = '#5a8fe0';
const BLUE = 'rgb(90, 143, 224)';
/** A retry comes 30 s after the failed sync; a little more for the sync itself. */
const RETRY_TIMEOUT = 75_000;

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test.afterEach(async ({ request }) => {
  await simDown(request, false);
});

test('the same tag changed on two devices offline: neither change is lost', async ({ page, request, browser }, testInfo) => {
  test.setTimeout(420_000);

  // A: a project in Drive with the tag Seabirds, the sync on.
  await page.goto('/projects');
  await importProject(page, 'Puffin census');
  await signIn(page);
  await saveToDrive(page, 'Puffin census');
  const file = await waitForOneFile(request, 'Puffin census.texproj');
  const key = `remote:${file.id}`;
  await createTag(page, 'Seabirds');
  await selectRows(page, ['Puffin census']);
  await selectionBar(page).getByRole('button', { name: 'Tags', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Seabirds' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Seabirds' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('checkbox', { name: 'Select Puffin census', exact: true }).uncheck();
  await turnOnInDashboard(page);
  await waitForDoc(request, ADA, (d) => tagNames(d).includes('Seabirds') && (d.organization.tagged[key] ?? []).length === 1);

  const b = await secondDevice(browser, testInfo);
  try {
    // B: turning the sync on brings the tag, on the project.
    await expect(projectList(b.page)).toHaveAttribute('data-status', 'ready');
    await turnOnInDashboard(b.page);
    await expect(tagEntry(b.page, 'Seabirds')).toBeVisible();
    await expect(projectRow(b.page, 'Puffin census').locator('[data-slot="row-tags"]')).toContainText('Seabirds');

    // Drive cannot be reached by either.
    await simDown(request, true);

    // A renames the tag.
    await sideList(page).getByRole('button', { name: 'Options for the tag Seabirds', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const rename = page.getByRole('dialog', { name: 'Edit the tag Seabirds', exact: true });
    await rename.getByLabel('Tag name', { exact: true }).fill('Seabird colonies');
    await rename.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(rename).toBeHidden();
    await expect(tagEntry(page, 'Seabird colonies')).toBeVisible();

    // B recolours it.
    await sideList(b.page).getByRole('button', { name: 'Options for the tag Seabirds', exact: true }).click();
    await b.page.getByRole('menuitem', { name: 'Change colour', exact: true }).click();
    const colour = b.page.getByRole('dialog', { name: 'Edit the tag Seabirds', exact: true });
    await colour.getByRole('radio', { name: 'Blue', exact: true }).check();
    await colour.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(colour).toBeHidden();
    await expect(tagEntry(b.page, 'Seabirds').locator('span[aria-hidden]').first()).toHaveCSS('background-color', BLUE);

    // Each tried 2 s later, could not reach Drive, and says so: it will sync when it can, nothing is lost.
    for (const p of [page, b.page]) {
      await expectSyncStatus(dashboardSync(p), 'offline');
      await expect(dashboardSync(p).locator('[data-slot="personal-sync-status"]')).toHaveText('Signed out or offline. It will sync when it can; nothing is lost.');
    }
    await page.screenshot({ path: testInfo.outputPath('a-offline.png') });

    // Drive is back: each tries again by itself, 30 s after its failed sync.
    await simDown(request, false);
    await expectSyncStatus(dashboardSync(page), 'synced', RETRY_TIMEOUT);
    await expectSyncStatus(dashboardSync(b.page), 'synced', RETRY_TIMEOUT);
    // The second of the two merged both changes into Drive's document.
    await waitForDoc(request, ADA, (d) => d.organization.tags.some((t) => t.name === 'Seabird colonies' && t.color === BLUE_HEX), RETRY_TIMEOUT);

    // The first of the two hears of the other's change at its next sync: a sign-in on each.
    await signInAgainAndSync(page, dashboardSync(page));
    await signInAgainAndSync(b.page, dashboardSync(b.page));

    for (const p of [page, b.page]) {
      await expect(tagEntry(p, 'Seabird colonies')).toBeVisible();
      await expect(tagEntry(p, 'Seabird colonies').locator('span[aria-hidden]').first()).toHaveCSS('background-color', BLUE);
      await expect(tagEntry(p, 'Seabirds')).toHaveCount(0);
      await expect(sideList(p).locator('[data-tag]:not([data-tag=""])')).toHaveCount(1);
      await expect(projectRow(p, 'Puffin census').locator('[data-slot="row-tags"]')).toContainText('Seabird colonies');
    }
    await page.screenshot({ path: testInfo.outputPath('a-merged.png') });
    await b.page.screenshot({ path: testInfo.outputPath('b-merged.png') });

    const doc = await waitForDoc(request, ADA, () => true);
    expect(doc.organization.tags.map((t) => [t.name, t.color])).toEqual([['Seabird colonies', BLUE_HEX]]);
    expect(doc.organization.tagged[key]?.length).toBe(1);
  } finally {
    await b.context.close();
  }
});
