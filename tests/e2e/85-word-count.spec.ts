// e2e 85: the word count of a known document shows the expected figures (worked
// out by hand, and checked against countWords in packages/domain/src/word-count.test.ts
// on the same text), lists the words of each file, says what is counted, and names
// the \input file the project does not have.
import { expect, test } from '@playwright/test';
import { importAndCompile } from './compile-tools';

const FILES = {
  'main.tex': String.raw`\documentclass{article}
\title{Ignored title words}
\begin{document}
\section{Seabirds of the north}
Gannets plunge into the cold sea. % a comment is not counted
Their dives reach $v = 24$ metres per second.
\begin{equation}
  E = mc^2
\end{equation}
\begin{figure}
  \centering
  \caption{A gannet in flight}
\end{figure}
\input{chapters/puffins}
\input{chapters/missing}
\end{document}
`,
  'chapters/puffins.tex': String.raw`Puffins nest in burrows on the cliffs.\footnote{Mostly in spring.}
`,
};

test('the word count shows the figures of a known document and names a missing \\input file', async ({ page }, testInfo) => {
  // chapters/missing.tex is not there, so the compile ends with an error; the count does not need it.
  await importAndCompile(page, 'Seabird count', FILES);

  await page.getByRole('banner', { name: 'Project toolbar' }).getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Word count', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Word count' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('The preamble, comments, math, commands and the bibliography are not counted.');

  const totals = dialog.getByRole('definition');
  const figure = (term: string) => dialog.locator('[data-count]', { has: page.getByRole('term').filter({ hasText: term }) }).getByRole('definition');
  await expect(totals).toHaveCount(5);
  // Words: 6 + 6 in main.tex (not the comment, not the formula) and 7 in puffins.tex.
  await expect(figure('Words in the text')).toHaveText('19');
  // The section's 4 words and the \title's 3 (texcount counts \title as a heading).
  await expect(figure('Words in headings')).toHaveText('7');
  // The caption's 4 and the footnote's 3.
  await expect(figure('Words in captions and footnotes')).toHaveText('7');
  await expect(figure('Inline formulas')).toHaveText('1');
  await expect(figure('Displayed formulas')).toHaveText('1');

  const files = dialog.getByRole('region', { name: 'Words in the text, by file' });
  await expect(files.getByRole('row')).toHaveCount(3);
  await expect(files.getByRole('row', { name: /main\.tex/ })).toContainText('12');
  await expect(files.getByRole('row', { name: /chapters\/puffins\.tex/ })).toContainText('7');

  const missing = dialog.locator('[data-slot="word-count-missing"]');
  await expect(missing).toContainText('1 file named by \\input or \\include is not in the project:');
  await expect(missing.getByRole('listitem')).toHaveText(['chapters/missing.tex']);
  await page.screenshot({ path: testInfo.outputPath('word-count.png') });

  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
});
