// e2e 124 (Review Focus 2): "Make a copy" of a project with a named version, a
// comment, a pending tracked insertion, a linked Zotero file, a tag, and a Drive file
// shared with a collaborator. The copy has the same files and the same PDF text (the
// suggestion's text is real text, as in an export), only its first version, no
// comments or suggestions, no sharing (only in this browser), no tag, and the Zotero
// link kept. The original is untouched.
import { expect, test } from '@playwright/test';
import { BOB, cursorAtEndOf } from './collab';
import { createTag, projectAction, selectRows, selectionBar, shareInDrive } from './dashboard';
import { expectSync, projectRow, saveStatus, saveToDrive, signIn, simReset, useDrive, waitForOneFile } from './drive';
import { expectOutcome, expectPdfText, replaceText } from './helpers';
import { closeHistory, nameCurrentState, namedItems, openHistory, versionItems } from './history';
import { commentOn, expectSaved, openItems, openReview, reviewPanel, thread, turnTrackingOn } from './review';
import { adaLibrary, linkCollection, linkedBar, treeFile, useZotero, zoteroAddItem, zoteroFixture, zoteroReset } from './zotero';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Engines, as Quokkasworth wrote~\cite{quokkasworth1843}.

Razorbills dive deep.
\bibliographystyle{plain}
\bibliography{references}
\end{document}
`;
const COMMENT = 'Is this the right source?';
const TYPED = ' Guillemots too.';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await zoteroReset(request);
  await useDrive(context);
  await useZotero(context);
});

test('a copy keeps the files, the settings and the Zotero link, and nothing else', async ({ page, request }, testInfo) => {
  const F = await zoteroFixture(request);
  await zoteroAddItem(request, adaLibrary(F), {
    itemType: 'book',
    title: 'Notes on the Analytical Engine',
    creators: [{ firstName: 'Ada', lastName: 'Quokkasworth' }],
    date: '1843',
    citationKey: 'quokkasworth1843',
    collections: [F.collections.thesis],
  });

  // The original: a cited Zotero collection, a named version, a comment, a pending insertion.
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByLabel('Project name').fill('Original paper');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expectOutcome(page, 'ok');
  await replaceText(page, MAIN);
  await linkCollection(page, { key: F.keys.good, collection: 'Thesis', entries: 5 });
  await treeFile(page, 'main.tex').click();
  await expectPdfText(page, 'Quokkasworth.');
  await openHistory(page);
  await nameCurrentState(page, 'Before the copy');
  await closeHistory(page);
  await commentOn(page, 'Razorbills dive', COMMENT);
  await turnTrackingOn(page);
  await cursorAtEndOf(page, 'Razorbills dive deep.');
  await page.keyboard.type(TYPED);
  await expectSaved(page);
  await expectPdfText(page, 'Guillemots too.');

  // In Drive, shared with Bob, and tagged.
  await page.getByRole('link', { name: 'Back to projects' }).click();
  await signIn(page);
  await saveToDrive(page, 'Original paper');
  const file = await waitForOneFile(request, 'Original paper.texproj');
  await shareInDrive(request, file.id, BOB);
  await createTag(page, 'Seabirds');
  await selectRows(page, ['Original paper']);
  await selectionBar(page).getByRole('button', { name: 'Tags', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Seabirds' }).click();
  await page.keyboard.press('Escape');
  await expect(projectRow(page, 'Original paper').locator('[data-slot="row-tags"]')).toContainText('Seabirds');

  // "Make a copy" from the row's menu: the dialog says what stays behind; the copy opens.
  await projectAction(page, 'Original paper', 'Make a copy');
  const dialog = page.getByRole('dialog', { name: 'Make a copy', exact: true });
  await expect(dialog).toContainText('history, comments, suggestions, sharing and tags stay with the original');
  await expect(dialog.getByLabel('Name of the copy', { exact: true })).toHaveValue('Original paper (copy)');
  await dialog.getByLabel('Name of the copy', { exact: true }).fill('Copied paper');
  await dialog.getByRole('button', { name: 'Make the copy', exact: true }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Copied paper');
  await expectOutcome(page, 'ok');

  // The same PDF text, the suggestion's text included.
  await expectPdfText(page, 'Quokkasworth.');
  await expectPdfText(page, 'Guillemots too.');
  // No comments, no suggestions (main.tex is the file shown: the panel lists its items).
  const panel = await openReview(page);
  await expect(openItems(panel)).toHaveCount(0);
  await expect(page.locator('[data-editor-path]:not([hidden]) .cm-review-insert')).toHaveCount(0);
  // The Zotero link kept.
  await treeFile(page, 'references.bib').click();
  await expect(linkedBar(page)).toBeVisible();
  await expect(linkedBar(page)).toContainText('Thesis');
  // Only in this browser: no Drive file, so no sharing.
  await expect(saveStatus(page)).toHaveAttribute('data-sync', 'local-only');
  // None of the original's versions: no named one, and at most the copy's own first version
  // (a project that was just made may not have recorded one yet).
  const history = await openHistory(page);
  await expect(namedItems(history)).toHaveCount(0);
  expect(await versionItems(history).count()).toBeLessThanOrEqual(1);
  await closeHistory(page);
  await page.screenshot({ path: testInfo.outputPath('copy.png') });

  // Back in the list: the copy has no tag and is in this browser only; the original keeps its tag.
  await page.getByRole('link', { name: 'Back to projects' }).click();
  await expect(projectRow(page, 'Copied paper')).toHaveAttribute('data-remote', 'local');
  await expect(projectRow(page, 'Copied paper').locator('[data-slot="row-tags"]')).toHaveCount(0);
  await expect(projectRow(page, 'Original paper').locator('[data-slot="row-tags"]')).toContainText('Seabirds');

  // The original is untouched: its named version, its comment and its suggestion, still in Drive.
  await page.getByRole('link', { name: 'Open Original paper', exact: true }).click();
  await expectOutcome(page, 'ok');
  await expectSync(page, 'synced');
  const original = await openReview(page);
  await expect(thread(original, COMMENT)).toBeVisible();
  await expect(openItems(reviewPanel(page))).toHaveCount(2);
  const originalHistory = await openHistory(page);
  await expect(namedItems(originalHistory)).toHaveCount(1);
  await expect(namedItems(originalHistory).first()).toHaveAttribute('data-label', 'Before the copy');
});
