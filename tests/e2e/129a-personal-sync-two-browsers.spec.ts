// e2e 129a (M4g, Task 6): two browsers of one Google account, the personal sync on in both, each
// changes something in turn; both end with the same tags, the same archive and the same personal
// words, with no reload. A browser receives the other's changes at its own next sync: 2 s after
// its own change (PERSONAL_SYNC_DEBOUNCE_MS), or right after a sign-in. Never on time alone.
import { expect, test } from '@playwright/test';
import { createTag, importProject, listEntry, projectAction, selectRows, selectionBar, sideList, tagEntry } from './dashboard';
import { openFromDrive, openProject, projectList, projectRow, saveToDrive, secondDevice, signIn, simReset, useDrive, waitForOneFile } from './drive';
import { closeEditorSettings, openEditorSettings } from './editor-aids';
import { expectOutcome } from './helpers';
import { dashboardSync, editorSync, expectSyncStatus, personalDoc, scopeWindows, signInAgainAndSync, tagNames, turnOnInDashboard, waitForDoc } from './personal-sync';
import { expectMarked, misspelling, openSpellingMenu } from './spelling';

/** The account of FakeAuth's default tokens (fake-token-N), which the simulator maps to Ada. */
const ADA = 'ada@example.test';

/** Compiles; two words the en-US dictionary does not know: one for each browser to add. */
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
  // Two compiles and two loads of the spell check engine.
  test.setTimeout(480_000);

  // Browser A: a project in Drive (tags and archive follow only projects in Drive), and the sync turned on.
  await page.goto('/projects');
  await importProject(page, 'Heron chapter', MAIN);
  await signIn(page);
  await saveToDrive(page, 'Heron chapter');
  const file = await waitForOneFile(request, 'Heron chapter.texproj');
  const key = `remote:${file.id}`;
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready');
  await turnOnInDashboard(page);
  // Google was asked once, from the click.
  expect(await scopeWindows(page)).toBe(1);
  // Nothing to keep yet (no tag, nothing archived, no word): no file is made in the user's Drive.
  expect(await personalDoc(request, ADA)).toBeNull();

  const b = await secondDevice(browser, testInfo);
  try {
    // Browser B: the project is there from Drive; the sync turned on too.
    await expect(projectList(b.page)).toHaveAttribute('data-status', 'ready');
    await expect(projectRow(b.page, 'Heron chapter')).toBeVisible();
    await turnOnInDashboard(b.page);

    // 1. A makes a tag, puts it on the project, archives the project.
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
    // 2 s later A's sync writes it to Drive.
    await waitForDoc(request, ADA, (d) => tagNames(d).includes('Thesis') && d.organization.archived.includes(key) && (d.organization.tagged[key] ?? []).length === 1);
    await expectSyncStatus(dashboardSync(page), 'synced');

    // 2. B makes a tag of its own: its sync, 2 s later, writes it and brings A's tag and archive. No reload.
    await createTag(b.page, 'Draft');
    await expect(tagEntry(b.page, 'Thesis')).toBeVisible();
    await expect(listEntry(b.page, 'archived')).toContainText('1');
    await listEntry(b.page, 'archived').click();
    await expect(projectRow(b.page, 'Heron chapter').locator('[data-slot="row-tags"]')).toContainText('Thesis');
    await waitForDoc(request, ADA, (d) => tagNames(d).includes('Draft') && tagNames(d).includes('Thesis'));
    await b.page.screenshot({ path: testInfo.outputPath('b-received-tags.png') });

    // 3. A opens the project (from its archive) and adds a word: A's sync writes it and brings B's tag.
    await listEntry(page, 'archived').click();
    await openProject(page, 'Heron chapter');
    await expectMarked(page, 'Kwongan');
    const menu = await openSpellingMenu(page, 'Kwongan');
    await menu.getByRole('menuitem', { name: 'Add to my words', exact: true }).click();
    await expect(misspelling(page, 'Kwongan')).toHaveCount(0);
    await waitForDoc(request, ADA, (d) => d.words.includes('Kwongan'));
    // The switch is in the editor settings too, beside "My words".
    const settingsA = await openEditorSettings(page);
    await expectSyncStatus(editorSync(settingsA), 'synced');
    await closeEditorSettings(page);

    // 4. B opens the project from Drive and adds the other word: its sync brings A's word.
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

    // 5. A, last to hear: its next sign-in syncs (no change of its own is needed).
    const settingsA2 = await openEditorSettings(page);
    await signInAgainAndSync(page, editorSync(settingsA2));
    await expect(settingsA2.locator('[data-slot="my-words-list"] li[data-word="Wandoo"]')).toBeVisible();
    await expect(settingsA2.locator('[data-slot="my-words-list"] li[data-word="Kwongan"]')).toBeVisible();
    await closeEditorSettings(page);

    // Both, back on their project lists (in the app, no reload): the same tags and the same archive.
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

    // Drive holds one document, with all of it and nothing else (no project name).
    const doc = await waitForDoc(request, ADA, () => true);
    expect([...tagNames(doc)].sort()).toEqual(['Draft', 'Thesis']);
    expect(doc.organization.archived).toEqual([key]);
    expect([...doc.words].sort()).toEqual(['Kwongan', 'Wandoo']);
    expect(JSON.stringify(doc)).not.toContain('Heron chapter');
  } finally {
    await b.context.close();
  }
});
