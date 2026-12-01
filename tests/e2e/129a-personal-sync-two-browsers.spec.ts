import { expect, test } from '@playwright/test';
import { createTag, importProject, listEntry, projectAction, selectRows, selectionBar, sideList, tagEntry } from './dashboard';
import { openFromDrive, openProject, projectList, projectRow, saveToDrive, secondDevice, signIn, simReset, useDrive, waitForOneFile } from './drive';
import { closeEditorSettings, openEditorSettings } from './editor-aids';
import { expectOutcome } from './helpers';
import { dashboardSync, editorSync, expectSyncStatus, personalDoc, scopeWindows, signInAgainAndSync, tagNames, turnOnInDashboard, waitForDoc } from './personal-sync';
import { expectMarked, misspelling, openSpellingMenu } from './spelling';

const ADA = 'ada@example.test';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Herons nest in the Kwongan heath under Wandoo trees.
\end{document}
`;

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('two browsers of one account end with the same tags, archive and words', async ({ page, request, browser }, testInfo) => {
  test.setTimeout(480_000);

  await page.goto('/projects');
  await importProject(page, 'Heron chapter', MAIN);
  await signIn(page);
  await saveToDrive(page, 'Heron chapter');
  const file = await waitForOneFile(request, 'Heron chapter.texproj');
  const key = `remote:${file.id}`;
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await turnOnInDashboard(page);
  expect(await scopeWindows(page)).toBe(1);
  expect(await personalDoc(request, ADA)).toBeNull();

  const b = await secondDevice(browser, testInfo);
  try {
    await expect(projectList(b.page)).toHaveAttribute('data-status', 'ready');
    await expect(projectRow(b.page, 'Heron chapter')).toBeVisible();
    await turnOnInDashboard(b.page);

    await createTag(page, 'Thesis');
    await selectRows(page, ['Heron chapter']);
    await selectionBar(page).getByRole('button', { name: 'Tags', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Thesis' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: 'Thesis' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await page.getByRole('checkbox', { name: 'Select Heron chapter', exact: true }).uncheck();
    await expect(projectRow(page, 'Heron chapter').locator('[data-slot="row-tags"]')).toContainText('Thesis');
    await projectAction(page, 'Heron chapter', 'Archive');
    await expect(listEntry(page, 'archived')).toContainText('1');
    await waitForDoc(request, ADA, (d) => tagNames(d).includes('Thesis') && d.organization.archived.includes(key) && (d.organization.tagged[key] ?? []).length === 1);
    await expectSyncStatus(dashboardSync(page), 'synced');

    await createTag(b.page, 'Draft');
    await expect(tagEntry(b.page, 'Thesis')).toBeVisible();
    await expect(listEntry(b.page, 'archived')).toContainText('1');
    await listEntry(b.page, 'archived').click();
    await expect(projectRow(b.page, 'Heron chapter').locator('[data-slot="row-tags"]')).toContainText('Thesis');
    await waitForDoc(request, ADA, (d) => tagNames(d).includes('Draft') && tagNames(d).includes('Thesis'));
    await b.page.screenshot({ path: testInfo.outputPath('b-received-tags.png') });

    await listEntry(page, 'archived').click();
    await openProject(page, 'Heron chapter');
    await expectMarked(page, 'Kwongan');
    const menu = await openSpellingMenu(page, 'Kwongan');
    await menu.getByRole('menuitem', { name: 'Add to my words', exact: true }).click();
    await expect(misspelling(page, 'Kwongan')).toHaveCount(0);
    await waitForDoc(request, ADA, (d) => d.words.includes('Kwongan'));
    const settingsA = await openEditorSettings(page);
    await expectSyncStatus(editorSync(settingsA), 'synced');
    await closeEditorSettings(page);

    await openFromDrive(b.page, 'Heron chapter');
    await expectOutcome(b.page, 'ok');
    await expectMarked(b.page, 'Wandoo');
    const menuB = await openSpellingMenu(b.page, 'Wandoo');
    await menuB.getByRole('menuitem', { name: 'Add to my words', exact: true }).click();
    const settingsB = await openEditorSettings(b.page);
    const wordsB = settingsB.locator('[data-slot="my-words-list"]');
    await expect(wordsB.locator('li[data-word="Wandoo"]')).toBeVisible();
    await expect(wordsB.locator('li[data-word="Kwongan"]')).toBeVisible({ timeout: 45_000 });
    await expectSyncStatus(editorSync(settingsB), 'synced');
    await closeEditorSettings(b.page);
    await waitForDoc(request, ADA, (d) => d.words.includes('Kwongan') && d.words.includes('Wandoo'));

    const settingsA2 = await openEditorSettings(page);
    await signInAgainAndSync(page, editorSync(settingsA2));
    await expect(settingsA2.locator('[data-slot="my-words-list"] li[data-word="Wandoo"]')).toBeVisible();
    await expect(settingsA2.locator('[data-slot="my-words-list"] li[data-word="Kwongan"]')).toBeVisible();
    await closeEditorSettings(page);

    for (const p of [page, b.page]) {
      await p.getByRole('link', { name: 'Back to projects', exact: true }).click();
      await expect(p).toHaveURL(/\/projects$/);
      await expect(tagEntry(p, 'Thesis')).toBeVisible();
      await expect(tagEntry(p, 'Draft')).toBeVisible();
      await expect(sideList(p).locator('[data-tag]:not([data-tag=""])')).toHaveCount(2);
      await expect(listEntry(p, 'archived')).toContainText('1');
      await listEntry(p, 'archived').click();
      await expect(projectRow(p, 'Heron chapter').locator('[data-slot="row-tags"]')).toContainText('Thesis');
    }
    await page.screenshot({ path: testInfo.outputPath('a-end.png') });
    await b.page.screenshot({ path: testInfo.outputPath('b-end.png') });

    const doc = await waitForDoc(request, ADA, () => true);
    expect([...tagNames(doc)].sort()).toEqual(['Draft', 'Thesis']);
    expect(doc.organization.archived).toEqual([key]);
    expect([...doc.words].sort()).toEqual(['Kwongan', 'Wandoo']);
    expect(JSON.stringify(doc)).not.toContain('Heron chapter');
  } finally {
    await b.context.close();
  }
});
