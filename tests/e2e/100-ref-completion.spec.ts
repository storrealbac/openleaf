// e2e 100: a label typed in one file is offered after \ref{ in another, with the
// heading it labels, without a compile; the choice goes in and the reference
// compiles to the section's number.
import { expect, test } from '@playwright/test';
import { editorOf, fileRow } from './actions';
import { cursorAtEndOf } from './collab';
import { importAndCompile } from './compile-tools';
import { expectOffered, lineWith } from './editor-aids';
import { documentText, expectOutcome, expectPdfText } from './helpers';

const MAIN = String.raw`\documentclass{article}
\begin{document}
\input{chapters/habitats}

Habitats:
\end{document}
`;
const CHAPTER = String.raw`\section{Quokka habitats}
Quokkas live on Rottnest Island.
`;

test('a label from another file is offered after \\ref{ with its heading, and compiles', async ({ page }, testInfo) => {
  await importAndCompile(page, 'Label completion', { 'main.tex': MAIN, 'chapters/habitats.tex': CHAPTER });
  await expectOutcome(page, 'ok');

  // The label, typed in the chapter (the brace closes itself as it is typed, and `}` steps over it).
  await fileRow(page, 'chapters/habitats.tex').click();
  await expect(editorOf(page, 'chapters/habitats.tex')).toBeVisible();
  await cursorAtEndOf(page, '\\section{Quokka habitats}');
  await page.keyboard.type('\\label{sec:habitats}');
  await expect(lineWith(page, '\\section{Quokka habitats}')).toHaveText('\\section{Quokka habitats}\\label{sec:habitats}');

  // In main.tex, \ref{ offers it with its heading.
  await fileRow(page, 'main.tex').click();
  await expect(editorOf(page, 'main.tex')).toBeVisible();
  await cursorAtEndOf(page, 'Habitats:');
  await page.keyboard.type(' Section~\\ref{');
  const option = await expectOffered(page, 'sec:habitats');
  await expect(option).toContainText('Quokka habitats');
  await page.screenshot({ path: testInfo.outputPath('ref-list.png') });
  await option.click();
  await expect(lineWith(page, 'Habitats:')).toHaveText('Habitats: Section~\\ref{sec:habitats}');
  await page.keyboard.press('End');
  await page.keyboard.type('.');
  expect(await documentText(page)).toContain('Habitats: Section~\\ref{sec:habitats}.');

  // The reference resolves (two passes of the engine): the section's number, no "??".
  await expectPdfText(page, 'Habitats: Section 1.');
});
