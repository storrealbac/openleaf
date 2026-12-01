import { expect, test } from '@playwright/test';
import { createProject, expectOutcome, replaceText } from './helpers';
import { chooseMode, drawn, mathRequests, typesetFormulas } from './visual';

const MAIN = String.raw`\documentclass{article}
\usepackage{amssymb}
\usepackage{xcolor}
\newcommand{\R}{\mathbb{R}}
\begin{document}
For every $x \in \R$ we have $x^2 \geq 0$.

A coloured one: $\textcolor{red}{y}$ stays as it is written.
\end{document}
`;

test('formulas are typeset with the preamble’s macro, a rejected one stays source, nothing is fetched in code mode', async ({ page }, testInfo) => {
  const requests = mathRequests(page);
  await createProject(page, 'Formulas');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');
  expect(requests.urls()).toEqual([]);

  await chooseMode(page, 'Visual');
  await expect(typesetFormulas(page)).toHaveCount(2, { timeout: 60_000 });
  await expect(page.locator(String.raw`[data-editor-path]:not([hidden]) .cm-ol-visual-math[aria-label="Formula: $x \\in \\R$"] [role="math"]`)).toHaveCount(1);
  const rejected = drawn(page, 'cm-ol-visual-mathRejected');
  await expect(rejected).toHaveCount(1);
  await expect(rejected).toContainText('\\textcolor{red}{y}');
  await page.screenshot({ path: testInfo.outputPath('formulas.png') });

  expect(requests.urls().some((u) => /math-engine-/.test(u))).toBe(true);
  const origin = new URL(page.url()).origin;
  for (const url of requests.urls()) expect(new URL(url).origin).toBe(origin);
});
