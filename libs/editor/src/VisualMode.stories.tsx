import { EditorView } from '@codemirror/view';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { LatexEditor, type MathLoader, type MathRenderer, type RemoteCursor, type RemoteCursorSource, type ReviewMark, type ReviewMarksSource } from './LatexEditor';

/*
 * The visual mode (M4h, Task 2): each construct with the cursor outside it (drawn) and inside
 * it (its source shown), a document with everything, a read-only one, and one with review
 * marks and a collaborator. Part 2 (Task 6): the folded preamble, the title block, figures
 * with images from a stand-in `images` (PNGs drawn on a canvas). Formulas come from a stand-in renderer (the app supplies MathJax):
 * a serif italic rendering of the source, deterministic for screenshots. No animation anywhere.
 */

/** A stand-in for the app's renderer: the source in a serif italic, `\bad` rejected. */
const renderer: MathRenderer = {
  render(tex, { display }) {
    if (tex.includes('\\bad')) return null;
    const el = document.createElement('span');
    el.textContent = tex.replace(/\\begin\{[^}]*\}|\\end\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    el.style.fontFamily = 'Georgia, "Times New Roman", serif';
    el.style.fontStyle = 'italic';
    if (display) el.style.fontSize = '1.15em';
    return el;
  },
};
const math: MathLoader = () => Promise.resolve(renderer);

const EVERYTHING = String.raw`\documentclass{article}
\newcommand{\R}{\mathbb{R}}
\begin{document}
\section{Introduction}
Some \textbf{bold}, \textit{italic}, \emph{emphasised}, \underline{underlined}, \texttt{typewriter} and \textsc{Small Caps} text,
with x\textsuperscript{2}, x\textsubscript{i}, a~tie and a line break\\
See \cite{knuth84}, \cite[p.~3]{lamport94}, Section~\ref{sec:intro}, \eqref{eq:one} and \label{sec:intro}.
A \href{https://example.org}{link}, \url{https://example.org/x} and a note\footnote{A short note.}.
% A comment stays as it is: \textbf{not drawn}
\subsection{Lists}
\begin{itemize}
  \item First point
  \item Second point
  \begin{enumerate}
    \item One
    \item Two
  \end{enumerate}
\end{itemize}
\begin{description}
  \item[Term] Its description
\end{description}
\subsection{Formulas}
Inline $x \in \R$ and a broken one $\bad{x}$.
\[
  e^{i\pi} + 1 = 0
\]
\begin{quote}
A quotation.
\end{quote}
\begin{figure}
\centering
\caption{A figure}
\end{figure}
\end{document}
`;

function staticMarks(marks: readonly ReviewMark[]): ReviewMarksSource {
  return { marks: () => marks, onChange: () => () => undefined };
}

function staticCursors(cursors: readonly RemoteCursor[]): RemoteCursorSource {
  return { current: () => cursors, subscribe: () => () => undefined };
}

const at = (text: string, needle: string, offset = 0) => {
  const i = text.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  return i + offset;
};

const meta = {
  title: 'Editor/Visual mode',
  component: LatexEditor,
  args: { ariaLabel: 'Source of main.tex', diagnostics: [], theme: 'light', initialText: EVERYTHING, mode: 'visual', math },
  render: (args, context) => (
    <div style={{ height: 520 }} className="overflow-hidden rounded-lg border">
      <LatexEditor {...args} theme={context.globals['theme'] === 'dark' ? 'dark' : 'light'} />
    </div>
  ),
} satisfies Meta<typeof LatexEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

function storyView(canvasElement: HTMLElement): EditorView {
  const dom = canvasElement.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('no editor in the story');
  return view;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

/** Waits for the formulas (typeset a task after they are drawn) and two frames. */
async function settled(): Promise<void> {
  await new Promise((r) => setTimeout(r, 100));
  await nextFrame();
  await nextFrame();
}

/** Puts the cursor at `pos` (end of text when absent), without the focus ring moving the page. */
function cursorAt(pos?: (text: string) => number) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const view = storyView(canvasElement);
    const text = view.state.doc.toString();
    view.dispatch({ selection: { anchor: pos ? pos(text) : text.length }, userEvent: 'select' });
    await settled();
  };
}

/** A small document of one construct, the cursor outside it (at the end). */
const outside = (text: string): Story => ({ args: { initialText: `${text}\n\nThe cursor is here.` }, play: cursorAt() });
/** The same, the cursor inside it: its source shows. */
const inside = (text: string, pos: (text: string) => number): Story => ({ args: { initialText: `${text}\n\nThe cursor is not here.` }, play: cursorAt(pos) });

const HEADINGS = String.raw`\section{A section}
\subsection*{A starred subsection}
\subsubsection{A subsubsection}
\paragraph{A paragraph heading} and its text.`;
export const Headings: Story = outside(HEADINGS);
export const HeadingsCursorInside: Story = inside(HEADINGS, (t) => at(t, 'A section', 2));

const STYLES = String.raw`Some \textbf{bold}, \textit{italic}, \emph{emphasised}, \underline{underlined}, \texttt{typewriter}, \textsc{Small Caps}, x\textsuperscript{2} and x\textsubscript{i}.`;
export const TextStyles: Story = outside(STYLES);
export const TextStylesCursorInside: Story = inside(STYLES, (t) => at(t, 'bold', 2));

const CHIPS = String.raw`See \cite{knuth84}, \cite[p.~3]{lamport94}, Section~\ref{sec:intro}, \eqref{eq:one}, \label{sec:intro},
a \href{https://example.org}{link}, \url{https://example.org/x} and a note\footnote{A short note about it.}.
A tie~here and a line break\\`;
export const Marks: Story = outside(CHIPS);
export const MarksCursorInCitation: Story = inside(CHIPS, (t) => at(t, 'knuth84', 2));
export const MarksCursorInLink: Story = { args: { initialText: `${CHIPS}\n\nend` }, play: cursorAt((t) => at(t, '{link}', 2)) };

const LISTS = String.raw`\begin{itemize}
  \item First point
  \item Second point
  \begin{enumerate}
    \item One
    \item Two
  \end{enumerate}
  \item Third point
\end{itemize}
\begin{description}
  \item[Term] Its description
\end{description}`;
export const Lists: Story = outside(LISTS);
export const ListsCursorOnBegin: Story = inside(LISTS, () => 3);

const ENVIRONMENTS = String.raw`\begin{figure}
\centering
\caption{A figure}
\end{figure}
\begin{quote}
A quotation.
\end{quote}
\begin{abstract}
The abstract.
\end{abstract}
\begin{verbatim}
\textbf{verbatim} stays as it is
\end{verbatim}`;
export const Environments: Story = outside(ENVIRONMENTS);
export const EnvironmentsCursorOnBegin: Story = inside(ENVIRONMENTS, () => 3);

const FORMULAS = String.raw`Inline $x^2 + y^2$ and \(a \in \R\), and a rejected $\bad{x}$ shown as source.
\[
  e^{i\pi} + 1 = 0
\]
\begin{equation}
  \int_0^1 f(x)\,dx
\end{equation}`;
export const Formulas: Story = outside(`\\newcommand{\\R}{\\mathbb{R}}\n${FORMULAS}`);
export const FormulasCursorInside: Story = inside(`\\newcommand{\\R}{\\mathbb{R}}\n${FORMULAS}`, (t) => at(t, 'x^2', 1));

/** Formulas while the renderer has not arrived: their source. */
export const FormulasLoading: Story = {
  args: { initialText: `${FORMULAS}\n\nend`, math: () => new Promise<MathRenderer>(() => undefined) },
  play: cursorAt(),
};

/** Comments and unknown commands, left exactly as source. */
export const LeftAsSource: Story = {
  args: { initialText: String.raw`% A comment with \textbf{markup}
\foo{unknown} \textbf x unbraced, \textbf{} empty, \sout{struck}.
\begin{theorem}
An unknown environment.
\end{theorem}

end` },
  play: cursorAt(),
};

export const Everything: Story = { play: cursorAt() };

export const EverythingReadOnly: Story = { args: { readOnly: true }, play: cursorAt((t) => at(t, 'knuth84', 2)) };

const ADA = { author: 'Ada Lovelace', color: '#d9480f' };
const BOB = { author: 'Bob', color: '#1c7ed6' };

/** A tracked deletion inside a heading, a comment across a formula, an insertion of markup, and a collaborator's caret in hidden markup. */
export const ReviewAndCollaborator: Story = {
  args: {
    reviewMarks: staticMarks([
      { kind: 'delete', id: 'd-head', from: at(EVERYTHING, 'Introduction'), to: at(EVERYTHING, 'Introduction'), text: 'An ', ...BOB },
      { kind: 'comment', id: 'c-formula', from: at(EVERYTHING, 'Inline'), to: at(EVERYTHING, ' and a broken'), ...ADA },
      { kind: 'insert', id: 'i-bold', from: at(EVERYTHING, '\\textbf{bold}'), to: at(EVERYTHING, '\\textbf{bold}', 8), ...ADA },
    ]),
    remoteCursors: staticCursors([{ id: 'bob', name: 'Bob', color: '#1c7ed6', anchor: at(EVERYTHING, '\\textit', 3), head: at(EVERYTHING, '\\textit', 3) }]),
  },
  play: async ({ canvasElement }) => {
    for (let i = 0; i < 50 && !canvasElement.querySelector('[data-review-id], [data-review-ids]'); i++) await new Promise((r) => setTimeout(r, 10));
    await cursorAt()({ canvasElement });
  },
};

// --- Part 2 (Task 6): the preamble, the title block and figures ---

const FRONT = String.raw`% !TEX program = pdflatex
\documentclass{article}
\usepackage{graphicx}
\usepackage{amsmath}
\newcommand{\R}{\mathbb{R}}
\title{A Study of \textbf{Visual} Editing\thanks{Written for the stories.}}
\author{Ada Lovelace \and Charles Babbage \\ Analytical Engine Society}
\date{\today}
\begin{document}
\maketitle
\begin{abstract}
We look at a document drawn as it will be printed, while its source stays the same.
\end{abstract}
\section{Introduction}
The body of the text.
\end{document}`;

/** The preamble folded, the title block, the abstract's heading. */
export const FrontMatter: Story = outside(FRONT);
/** The cursor in the preamble: it is open. */
export const FrontMatterPreambleOpen: Story = inside(FRONT, (t) => at(t, '\\usepackage{graphicx}', 3));
/** The cursor on \maketitle: its source. */
export const FrontMatterCursorOnMaketitle: Story = inside(FRONT, (t) => at(t, '\\maketitle', 2));
/** Read-only: everything drawn (the preamble folded), wherever the cursor is. */
export const FrontMatterReadOnly: Story = { args: { initialText: FRONT, readOnly: true }, play: cursorAt((t) => at(t, '\\usepackage', 3)) };

/** A PNG drawn on a canvas (a sky, a sun, a hill), as a blob: URL, as the app gives one. Deterministic. */
function drawnImage(width: number, height: number, sky: string, ground: string): Promise<string | null> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return Promise.resolve(null);
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#f59f00';
  context.beginPath();
  context.arc(width * 0.75, height * 0.3, height * 0.12, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = ground;
  context.beginPath();
  context.moveTo(0, height);
  context.quadraticCurveTo(width * 0.4, height * 0.35, width, height * 0.8);
  context.lineTo(width, height);
  context.fill();
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : null), 'image/png'));
}

const storyImages = new Map<string, Promise<string | null>>();
/** A stand-in for the app's `images`: two pictures; every other path is missing. */
const images = (path: string): Promise<string | null> => {
  const known = storyImages.get(path);
  if (known) return known;
  let made: Promise<string | null> = Promise.resolve(null);
  if (path === 'figures/landscape.png') made = drawnImage(640, 360, '#a5d8ff', '#2b8a3e');
  else if (path === 'figures/square.jpg') made = drawnImage(300, 300, '#ffe8cc', '#5c940d');
  storyImages.set(path, made);
  return made;
};

const FIGURES = String.raw`\begin{figure}[h]
\centering
\includegraphics[width=0.8\textwidth]{figures/landscape.png}
\caption{A landscape, at 0.8 of the text's width.}
\label{fig:landscape}
\end{figure}
\begin{figure}[h]
\includegraphics[width=0.3\linewidth]{figures/square}
\caption{A square found without its extension, not centred.}
\end{figure}`;

/** Waits until the figures' images have loaded (two seconds at most), then puts the cursor. */
function imagesLoaded(pos?: (text: string) => number) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    for (let i = 0; i < 200; i++) {
      const imgs = [...canvasElement.querySelectorAll<HTMLImageElement>('.cm-ol-visual-figure img')];
      if (imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await cursorAt(pos)({ canvasElement });
  };
}

/** Two figures: their images, captions, a hidden \centering and a label's chip. */
export const Figures: Story = { args: { initialText: `${FIGURES}\n\nThe cursor is here.`, images }, play: imagesLoaded() };
/** The cursor on an \includegraphics line: its source. */
export const FiguresCursorOnImage: Story = { args: { initialText: `${FIGURES}\n\nend`, images }, play: imagesLoaded((t) => at(t, '\\includegraphics', 3)) };
/** Images that have not arrived yet: their place is held. */
export const FiguresLoading: Story = { args: { initialText: `${FIGURES}\n\nend`, images: () => new Promise<string | null>(() => undefined) }, play: cursorAt() };
/** What is shown instead of an image: a PDF, a type not previewed, a missing file; and an option left as source. */
export const FiguresPlaceholders: Story = {
  args: {
    initialText: String.raw`\includegraphics{figures/plot.pdf}
\includegraphics{figures/diagram.eps}
\includegraphics{figures/missing.png}
\includegraphics[angle=90]{figures/landscape.png}

end`,
    images,
  },
  play: cursorAt(),
};
/** Read-only: figures and captions drawn wherever the cursor is. */
export const FiguresReadOnly: Story = { args: { initialText: `${FIGURES}\n\nend`, images, readOnly: true }, play: imagesLoaded((t) => at(t, 'A landscape', 3)) };

// Paste (Part 2, Task 6): text copied from a word processor arrives as LaTeX, with a quiet
// control at its end. The clipboard event is built by hand, as the tests do.

const PASTED_HTML =
  '<meta charset="utf-8"><h2>Results</h2><p>The <b>main</b> finding, in <i>italics</i>, with a <a href="https://example.org">link</a>.</p>' +
  '<ul><li>First</li><li>Second</li></ul><img src="figure.png">';

/** Pastes PASTED_HTML at the end of the text, as the browser would; then `after` (e.g. opens the menu). */
function pasted(after?: (canvasElement: HTMLElement) => void) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const view = storyView(canvasElement);
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length }, userEvent: 'select' });
    const data = new DataTransfer();
    data.setData('text/html', PASTED_HTML);
    data.setData('text/plain', 'Results\nThe main finding, in italics, with a link.\nFirst\nSecond');
    view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    await settled();
    after?.(canvasElement);
    await settled();
  };
}

/** After a formatted paste: the LaTeX in the text, the control "Pasted with formatting" at its end. */
export const PastedWithFormatting: Story = { args: { initialText: 'Text before the paste.\n\n' }, play: pasted() };
/** The control's menu open: "Keep formatting" (focused) and "Paste as plain text". */
export const PasteOptionsOpen: Story = {
  args: { initialText: 'Text before the paste.\n\n' },
  play: pasted((canvasElement) => canvasElement.querySelector<HTMLButtonElement>('.cm-ol-paste-button')?.click()),
};
