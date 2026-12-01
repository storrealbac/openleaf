import { expect, test } from '@playwright/test';
import { createProject, cursorBeforeEndDocument, expectOutcome, expectPdfText, replaceText } from './helpers';
import { misspellings, spellNote } from './spelling';

const MAIN = String.raw`\documentclass{article}
\begin{document}
We wrote teh first draft.
\end{document}
`;

test('a dictionary that cannot be downloaded leaves the editor working, unmarked, with one note', async ({ page }, testInfo) => {
  let refused = 0;
  await page.context().route(/\/assets\/index-[^/]*\.(dic|aff)(\?|$)/, async (route) => {
    refused++;
    await route.abort('failed');
  });

  await createProject(page, 'No dictionary');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  const note = spellNote(page, 'unavailable');
  await expect(note).toHaveCount(1, { timeout: 120_000 });
  await expect(note).toContainText('Spell check could not be loaded in this browser.');
  await expect(note.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
  expect(refused).toBeGreaterThan(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(misspellings(page)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('unavailable.png') });

  await cursorBeforeEndDocument(page);
  await page.keyboard.type('Still writing.\n');
  await expectPdfText(page, 'Still writing.');
  await expect(note).toHaveCount(1);
  await expect(misspellings(page)).toHaveCount(0);
});
