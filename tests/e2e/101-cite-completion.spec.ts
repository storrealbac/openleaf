// e2e 101: a .bib entry is offered after \cite{ with its author, year and title; a
// second key is offered after the comma, and choosing it keeps the first; both are in
// the PDF's bibliography.
import { expect, test } from '@playwright/test';
import { cursorAtEndOf } from './collab';
import { importAndCompile } from './compile-tools';
import { completionList, completionOption, expectOffered, lineWith } from './editor-aids';
import { documentText, expectOutcome, expectPdfText } from './helpers';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Marsupials
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
// Book titles: the plain style leaves their case alone and sets each on one line.
const BIB = `@book{marlow2020,
  author = {Ada Marlow},
  title = {Quokkas},
  publisher = {Island Press},
  year = {2020}
}

@book{whitfield2021,
  author = {Bea Whitfield},
  title = {Wallabies},
  publisher = {Island Press},
  year = {2021}
}
`;

test('\\cite{ offers the .bib entries, a second key after a comma, and both reach the bibliography', async ({ page }, testInfo) => {
  await importAndCompile(page, 'Citation completion', { 'main.tex': MAIN, 'refs.bib': BIB });
  await expectOutcome(page, 'ok');

  await cursorAtEndOf(page, 'Marsupials');
  await page.keyboard.type(' \\cite{');
  const first = await expectOffered(page, 'marlow2020');
  await expect(first).toContainText('Marlow, 2020. Quokkas');
  await expect(await expectOffered(page, 'whitfield2021')).toContainText('Whitfield, 2021. Wallabies');
  await page.screenshot({ path: testInfo.outputPath('cite-list.png') });
  // Typing filters the list; Enter takes the one left.
  await page.keyboard.type('marl');
  await expect(completionList(page).locator('[role="option"]')).toHaveCount(1);
  await expect(completionOption(page, 'marlow2020')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(lineWith(page, 'Marsupials')).toHaveText('Marsupials \\cite{marlow2020}');

  // After a comma the list opens again for the next key; the choice keeps the first.
  await page.keyboard.type(',');
  const second = await expectOffered(page, 'whitfield2021');
  await second.click();
  await expect(lineWith(page, 'Marsupials')).toHaveText('Marsupials \\cite{marlow2020,whitfield2021}');
  await page.keyboard.press('End');
  await page.keyboard.type('.');
  expect(await documentText(page)).toContain('Marsupials \\cite{marlow2020,whitfield2021}.');

  // BibTeX runs: both numbers in the text and both entries in the bibliography.
  await expectPdfText(page, 'Marsupials [1, 2].');
  await expectPdfText(page, 'Quokkas');
  await expectPdfText(page, 'Wallabies');
});
