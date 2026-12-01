import { expect, test } from '@playwright/test';
import { createProject, expectOutcome, replaceText } from './helpers';
import { expectMarked, misspelling, misspellings } from './spelling';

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
  await expect(misspellings(page)).toHaveCount(1);
  await expect(misspelling(page, 'teh')).toHaveCount(1);
  const line = page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: 'We wrote' });
  await expect(line.locator('.cm-spellingError')).toHaveCount(1);
  await expect(line.locator('.cm-spellingError')).toHaveText('teh');
  for (const text of ['\\label{sec:tehsetup}', 'plots/tehresultz', 'x_{teh}', '% teh comment', 'teh verbatim']) {
    await expect(page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: text }).first().locator('.cm-spellingError')).toHaveCount(0);
  }
  await page.screenshot({ path: testInfo.outputPath('prose-only.png') });
});
