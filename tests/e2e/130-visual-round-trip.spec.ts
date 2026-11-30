// e2e 130: switching to visual and back changes no character of a document that has every
// construct the visual mode draws (and some it leaves as source), and the project has no new
// edit: the exported main.tex is the same bytes before, in visual mode after moving the cursor
// through it, and back in code; an undo afterwards has nothing to undo. The figure's PNG is
// drawn from the project's own file (a blob: URL).
import { expect, test } from '@playwright/test';
import { exportFiles, pageErrors } from './actions';
import { importProject, noisePng } from './compile-tools';
import { expectOutcome } from './helpers';
import { chooseMode, drawn, editorRoot, typesetFormulas } from './visual';

const MAIN = String.raw`\documentclass{article}
\usepackage{amsmath}
\usepackage{amssymb}
\usepackage{graphicx}
\usepackage{hyperref}
\newcommand{\R}{\mathbb{R}}
\title{Every Construct}
\author{Ada Lovelace}
\date{}
\begin{document}
\maketitle
\begin{abstract}
A short abstract.
\end{abstract}
\section{Introduction}\label{sec:intro}
Plain, \textbf{bold}, \textit{italic}, \emph{emphasis}, \underline{under}, \texttt{mono}, \textsc{caps}, x\textsuperscript{2} and H\textsubscript{2}O.
See~\cite{knuth84}, Section~\ref{sec:intro}, \href{https://example.org}{a link}, \url{https://example.org} and a note\footnote{A footnote.}.\\
A line after a break. % a comment
Made with \LaTeX{} on a good day.
\subsection{Lists}
\begin{itemize}
  \item First
  \item Second
  \begin{enumerate}
    \item Nested one
  \end{enumerate}
\end{itemize}
\begin{description}
  \item[Term] Its description.
\end{description}
\subsubsection{Formulas}
Inline $x \in \R$ and \(a^2 + b^2 = c^2\).
\[
  \int_0^1 x\,dx = \frac{1}{2}
\]
\begin{equation}
  e^{i\pi} + 1 = 0
\end{equation}
\paragraph{Environments}
\begin{quote}
Quoted text.
\end{quote}
\begin{center}
Centred text.
\end{center}
\begin{figure}[h]
  \centering
  \includegraphics[width=2cm]{img/dot.png}
  \caption{A dot.}
\end{figure}
\begin{table}[h]
  \centering
  \begin{tabular}{ll}
    a & b \\
  \end{tabular}
  \caption{A table.}
\end{table}
\begin{verbatim}
\textbf{not bold}
\end{verbatim}
\begin{thebibliography}{9}
\bibitem{knuth84} D. E. Knuth. The TeXbook. 1984.
\end{thebibliography}
\end{document}
`;

test('visual and back changes no character, and the project has no new edit', async ({ page }, testInfo) => {
  const errors = pageErrors(page);
  await importProject(page, 'Round trip', { 'main.tex': MAIN, 'img/dot.png': noisePng(16) });
  await expectOutcome(page, 'ok');
  const saveState = page.locator('[data-slot="save-state"]');
  await expect(saveState).toHaveAttribute('data-status', 'saved');
  expect((await exportFiles(page)).get('main.tex')?.toString('utf8')).toBe(MAIN);

  await chooseMode(page, 'Visual');
  // Drawn: headings, bold, list markers, typeset formulas (the real MathJax), the figure's own image.
  await expect(drawn(page, 'cm-ol-visual-heading').first()).toBeVisible();
  await expect(drawn(page, 'cm-ol-visual-bold').first()).toHaveText('bold');
  await expect.poll(() => typesetFormulas(page).count(), { timeout: 60_000 }).toBeGreaterThan(0);
  await page.screenshot({ path: testInfo.outputPath('visual.png') });

  // The cursor through the whole text, by keyboard: every construct shown as source and hidden again.
  await drawn(page, 'cm-ol-visual-bold').first().click();
  await page.keyboard.press('ControlOrMeta+Home');
  for (let i = 0; i < 80; i++) await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ControlOrMeta+End');
  // The figure, scrolled into view at the end, shows the project's PNG from a blob: URL of this page.
  await expect(page.locator('[data-editor-path]:not([hidden]) .cm-ol-visual-figure img').first()).toHaveAttribute('src', /^blob:/, { timeout: 30_000 });
  await page.keyboard.press('ControlOrMeta+Home');
  expect((await exportFiles(page)).get('main.tex')?.toString('utf8')).toBe(MAIN);

  await chooseMode(page, 'Code');
  await expect(editorRoot(page)).not.toHaveClass(/cm-ol-visualMode/);
  expect((await exportFiles(page)).get('main.tex')?.toString('utf8')).toBe(MAIN);

  // Nothing to undo: no edit was made by switching, moving or drawing.
  await page.locator('[data-editor-path]:not([hidden]) .cm-content').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  expect((await exportFiles(page)).get('main.tex')?.toString('utf8')).toBe(MAIN);
  await expect(saveState).toHaveAttribute('data-status', 'saved');
  expect(errors).toEqual([]);
});
