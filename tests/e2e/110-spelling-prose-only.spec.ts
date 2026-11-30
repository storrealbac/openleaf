// e2e 110 (Review Focus 2): with the real engine and the English dictionary, `teh` in a
// sentence is marked; the same letters, and other non-words, in a command's argument, a label,
// a citation key, a path, math, a comment and verbatim are not. Nothing else is marked.
import { expect, test } from '@playwright/test';
import { createProject, expectOutcome, replaceText } from './helpers';
import { expectMarked, misspelling, misspellings } from './spelling';

// \includegraphics sits inside \iffalse, so the document compiles without the image; the spell
// check reads it as written all the same.
const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Introduction}\label{sec:tehsetup}
We wrote teh first draft, see \cite{tehknuth84} and Section~\ref{sec:tehsetup}.
\iffalse\includegraphics{plots/tehresultz}\fi
The value $x_{teh} + maxx$ is small. % teh comment
\begin{verbatim}
teh verbatim
\end{verbatim}
\end{document}
`;

test('only the word in the running text is marked', async ({ page }, testInfo) => {
  await createProject(page, 'Prose only');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  await expectMarked(page, 'teh');
  // One check answers every visible word at once: the marks are all drawn now.
  await expect(misspellings(page)).toHaveCount(1);
  await expect(misspelling(page, 'teh')).toHaveCount(1);
  const line = page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: 'We wrote' });
  // The citation key and the reference on the same line are not marked: its only mark is the word.
  await expect(line.locator('.cm-spellingError')).toHaveCount(1);
  await expect(line.locator('.cm-spellingError')).toHaveText('teh');
  for (const text of ['\\label{sec:tehsetup}', 'plots/tehresultz', 'x_{teh}', '% teh comment', 'teh verbatim']) {
    await expect(page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: text }).first().locator('.cm-spellingError')).toHaveCount(0);
  }
  await page.screenshot({ path: testInfo.outputPath('prose-only.png') });
});
