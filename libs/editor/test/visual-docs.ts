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

/**
 * A stand-in for the app's renderer: a span with the source in brackets; rejects `\bad`. Counts
 * its calls. With `pending`, each element comes back empty with `data-math-pending`, as @lib/math
 * returns one whose font data is still being fetched; `settle()` then fills them (`'fill'`) or
 * marks them failed with their source as text (`'fail'`), and dispatches `math-settled` on each,
 * once. `listeners()` counts the `math-settled` listeners still attached to its elements.
 */
export function standInMath(opts: { delayMs?: number; pending?: 'fill' | 'fail' } = {}) {
  const calls: { tex: string; display: boolean; macros: string }[] = [];
  const waiting: { el: HTMLElement; tex: string }[] = [];
  const listening = new Set<EventListenerOrEventListenerObject>();
  const fill = (el: HTMLElement, tex: string): void => {
    el.className = 'typeset';
    el.textContent = `⟦${tex.trim()}⟧`;
  };
  const renderer: MathRenderer = {
    render(tex, { display, macros }) {
      calls.push({ tex, display, macros });
      if (tex.includes('\\bad')) return null;
      const el = document.createElement('span');
      if (display) el.style.display = 'inline-block';
      if (!opts.pending) {
        fill(el, tex);
        return el;
      }
      el.setAttribute('data-math-pending', '');
      el.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
        if (type === 'math-settled') listening.add(listener);
        HTMLElement.prototype.addEventListener.call(el, type, listener, o);
      }) as typeof el.addEventListener;
      el.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => {
        if (type === 'math-settled') listening.delete(listener);
        HTMLElement.prototype.removeEventListener.call(el, type, listener, o);
      }) as typeof el.removeEventListener;
      waiting.push({ el, tex });
      return el;
    },
  };
  const settle = (): void => {
    for (const { el, tex } of waiting.splice(0)) {
      if (opts.pending === 'fail') {
        el.textContent = tex;
        el.setAttribute('data-math-failed', '');
      } else {
        fill(el, tex);
      }
      el.removeAttribute('data-math-pending');
      el.dispatchEvent(new Event('math-settled'));
    }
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
  return {
    renderer,
    loader,
    calls,
    loads: () => loads,
    release: () => release?.(),
    settle,
    waiting: () => waiting.map((w) => w.el),
    listeners: () => listening.size,
  };
}
