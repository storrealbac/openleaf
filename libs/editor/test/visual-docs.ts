import type { MathLoader, MathRenderer } from '../src/index';

/** A document with every construct the visual mode draws, and some it leaves as source. */
export const EVERYTHING = String.raw`\documentclass{article}
\newcommand{\R}{\mathbb{R}}
\DeclareMathOperator{\Tr}{Tr}
\begin{document}
\section{Introduction}
Some \textbf{bold}, \textit{italic}, \emph{emphasis}, \underline{underlined}, \texttt{typewriter} and \textsc{small caps} text.
Powers: x\textsuperscript{2} and x\textsubscript{i}; a~tie and a break\\
See \cite{knuth84}, \cite[p.~3]{lamport94}, \ref{sec:intro}, \eqref{eq:one} and \label{sec:intro} here.
A \href{https://example.org}{link}, a \url{https://example.org/x} and a note\footnote{A short note.}.
% a comment with \textbf{markup} stays as it is
\subsection*{Starred}
\subsection[Short]{A longer title}
\paragraph{Para}
\begin{itemize}
  \item First
  \item Second
  \begin{enumerate}
    \item One
    \item Two
  \end{enumerate}
  \item Third
\end{itemize}
\begin{description}
  \item[Term] Its description
\end{description}
\begin{figure}[h]
\centering
\caption{A figure}
\end{figure}
\begin{table}
A table
\end{table}
\begin{quote}
A quotation.
\end{quote}
\begin{center}
Centred.
\end{center}
\begin{abstract}
The abstract.
\end{abstract}
\begin{verbatim}
\textbf{not bold}
\end{verbatim}
Inline $x^2$ and \(y \in \R\) formulas.
\[
\Tr(A) = 1
\]
\begin{equation}
a = b
\end{equation}
\begin{align*}
c &= d
\end{align*}
Unknown \foo{bar} and \textbf x unbraced.
\end{document}
`;

/** A stand-in for the app's renderer: a span with the source in brackets; rejects `\bad`. Counts its calls. */
export function standInMath(opts: { delayMs?: number } = {}) {
  const calls: { tex: string; display: boolean; macros: string }[] = [];
  const renderer: MathRenderer = {
    render(tex, { display, macros }) {
      calls.push({ tex, display, macros });
      if (tex.includes('\\bad')) return null;
      const el = document.createElement('span');
      el.className = 'typeset';
      el.textContent = `⟦${tex.trim()}⟧`;
      if (display) el.style.display = 'inline-block';
      return el;
    },
  };
  let loads = 0;
  let release: (() => void) | null = null;
  const loader: MathLoader = () => {
    loads++;
    if (opts.delayMs === undefined) return Promise.resolve(renderer);
    return new Promise((resolve) => {
      release = () => resolve(renderer);
      if (opts.delayMs !== Infinity) setTimeout(() => resolve(renderer), opts.delayMs);
    });
  };
  return { renderer, loader, calls, loads: () => loads, release: () => release?.() };
}
