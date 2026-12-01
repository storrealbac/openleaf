// e2e 111 (Review Focus 5): the menu on a misspelling offers the right word among the engine's
// suggestions; choosing it fixes the text and, after the compile that follows, the PDF. With
// track changes on, a chosen suggestion is a tracked edit by this user (signed out:
// "Anonymous"), not an untracked one, and the PDF has the new word.
import { expect, test } from '@playwright/test';
import { createProject, documentText, expectOutcome, expectPdfText, replaceText } from './helpers';
import { changes, turnTrackingOn } from './review';
import { expectMarked, misspelling, openSpellingMenu } from './spelling';

const MAIN = String.raw`\documentclass{article}
\begin{document}
We wrote teh first draft.

They recieve the data on Monday.
\end{document}
`;

test('a suggestion fixes the word, and is a tracked change while tracking is on', async ({ page }, testInfo) => {
  await createProject(page, 'Suggestions');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');
  await expectMarked(page, 'teh');
  await expectMarked(page, 'recieve');

  // The engine's suggestions: the right word is among them (the whole list is the dictionary's).
  const menu = await openSpellingMenu(page, 'teh');
  await expect(menu.getByRole('menuitem', { name: 'Add to my words', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('menu.png') });
  await menu.getByRole('menuitem', { name: 'the', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect.poll(() => documentText(page)).toContain('We wrote the first draft.');
  await expect(misspelling(page, 'teh')).toHaveCount(0);
  await expectPdfText(page, 'We wrote the first draft.');

  // Track changes on: choosing a suggestion is a suggestion of this user's.
  await turnTrackingOn(page);
  const panel = page.getByRole('region', { name: 'Review', exact: true });
  await expect(changes(panel)).toHaveCount(0);
  const again = await openSpellingMenu(page, 'recieve');
  await again.getByRole('menuitem', { name: 'receive', exact: true }).click();
  await expect.poll(() => documentText(page)).toContain('They receive the data on Monday.');
  const insertion = changes(panel, 'insert');
  await expect(insertion).toHaveCount(1);
  await expect(insertion).toContainText('receive');
  await expect(insertion.getByRole('button', { name: /^Insertion by Anonymous/ })).toBeVisible();
  // The replaced word is a deletion by the same user, or none at all: nothing untracked, nobody else.
  const all = changes(panel);
  expect(await all.count()).toBeLessThanOrEqual(2);
  for (const item of await all.all()) await expect(item.getByRole('button', { name: /^Accept (insertion|deletion) by Anonymous$/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('tracked.png') });
  await expectPdfText(page, 'They receive the data on Monday.');
});
