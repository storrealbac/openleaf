// e2e 132: formulas in visual mode are typeset by the real MathJax (our own build), with a macro
// from the preamble (\newcommand{\R}); a formula MathJax rejects (\textcolor: LaTeX has it through
// xcolor, this MathJax build does not) stays source with a quiet mark. In code mode not one
// MathJax file is requested: the page's request log is empty of them until visual mode draws a
// formula, and then has them (so the pattern is the right one).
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
  // Code mode, the default, with three formulas on screen and a compile done: no MathJax file asked for.
  expect(requests.urls()).toEqual([]);

  await chooseMode(page, 'Visual');
  // Wait for the typeset elements (MathJax and its font data arrive first), never for time.
  await expect(typesetFormulas(page)).toHaveCount(2, { timeout: 60_000 });
  // The one with the macro is among them, named by its source (delimiters included; CSS escapes each backslash).
  await expect(page.locator(String.raw`[data-editor-path]:not([hidden]) .cm-ol-visual-math[aria-label="Formula: $x \\in \\R$"] [role="math"]`)).toHaveCount(1);
  // The rejected one: its source, with the quiet mark, no error box.
  const rejected = drawn(page, 'cm-ol-visual-mathRejected');
  await expect(rejected).toHaveCount(1);
  await expect(rejected).toContainText('\\textcolor{red}{y}');
  await page.screenshot({ path: testInfo.outputPath('formulas.png') });

  // The request log now has MathJax's files: the pattern above matches what is fetched.
  expect(requests.urls().some((u) => /math-engine-/.test(u))).toBe(true);
  // All of them from this origin.
  const origin = new URL(page.url()).origin;
  for (const url of requests.urls()) expect(new URL(url).origin).toBe(origin);
});
