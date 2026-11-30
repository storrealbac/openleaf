import { openSearchPanel, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { LatexEditor, type RemoteCursor, type RemoteCursorSource, type ReviewMark, type ReviewMarksSource } from './LatexEditor';
import { openMarkAtCursor } from './review-marks';

const SAMPLE = String.raw`\documentclass{article}
\usepackage{amsmath}
\title{A short note}
\author{Ada Lovelace}

\begin{document}
\maketitle

\section{Introduction}
% A comment explains the next paragraph.
This is \textbf{bold}, \emph{emphasised} and \texttt{monospace} text,
with a reference to Section~\ref{sec:result} and a citation \cite{knuth84}.

\section{Result}\label{sec:result}
\begin{equation}
  e^{i\pi} + 1 = 0
\end{equation}

\begin{itemize}
  \item First point, with inline math $a^2 + b^2 = c^2$.
  \item Second point.
\end{itemize}
\end{document}
`;

function longDocument(): string {
  const parts = [String.raw`\documentclass{book}`, String.raw`\begin{document}`];
  for (let chapter = 1; chapter <= 12; chapter++) {
    parts.push(String.raw`\chapter{Chapter ${chapter}}`);
    for (let p = 1; p <= 4; p++) {
      parts.push(
        `Paragraph ${p} of chapter ${chapter}. A long line of prose wraps softly at the edge of the editor instead of scrolling sideways, as LaTeX source often has paragraphs written on one line.`,
        String.raw`\[ \sum_{k=1}^{${p}} k = \frac{${p}(${p}+1)}{2} \]`,
        '',
      );
    }
  }
  parts.push(String.raw`\end{document}`);
  return parts.join('\n');
}

/** Fixed cursors, as a collaboration binding would report them. */
function staticCursors(cursors: readonly RemoteCursor[]): RemoteCursorSource {
  return { current: () => cursors, subscribe: () => () => undefined };
}

/** Where `needle` starts (or ends) in the sample. */
function start(needle: string): number {
  const i = SAMPLE.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle} in the sample`);
  return i;
}
const end = (needle: string): number => start(needle) + needle.length;

/** Two other people: Ada's caret inside a sentence, Bob selecting the equation. */
const TWO_PEOPLE = staticCursors([
  { id: 'ada', name: 'Ada Lovelace', color: '#d9480f', anchor: start('emphasised'), head: start('emphasised') },
  { id: 'bob', name: 'Bob', color: '#1c7ed6', anchor: start('e^{i'), head: end('+ 1 = 0') },
]);

const meta = {
  title: 'Editor/LatexEditor',
  component: LatexEditor,
  args: { ariaLabel: 'Source of main.tex', diagnostics: [], theme: 'light', initialText: SAMPLE },
  // The editor follows the Storybook theme toolbar, as the app passes its own theme.
  render: (args, context) => (
    <div style={{ height: 520 }} className="overflow-hidden rounded-lg border">
      <LatexEditor {...args} theme={context.globals['theme'] === 'dark' ? 'dark' : 'light'} />
    </div>
  ),
} satisfies Meta<typeof LatexEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { args: { initialText: '' } };

export const LongDocument: Story = { args: { initialText: longDocument() } };

export const WithDiagnostics: Story = {
  args: {
    diagnostics: [
      { line: 11, severity: 'error', message: 'Undefined control sequence.' },
      { line: 12, severity: 'warning', message: 'Citation `knuth84` undefined.' },
      { line: 20, severity: 'info', message: 'Overfull \\hbox (1.2pt too wide).' },
    ],
  },
};

export const ReadOnly: Story = { args: { readOnly: true } };

export const WithCollaborators: Story = { args: { remoteCursors: TWO_PEOPLE } };

export const ReadOnlyWithCollaborators: Story = { args: { readOnly: true, remoteCursors: TWO_PEOPLE } };

// ---------------------------------------------------------------------------------------
// Review marks: comments and tracked changes, as @lib/collab-yjs reviewMarksSource reports them.

/** Fixed marks; each story builds its own list. */
function staticMarks(marks: readonly ReviewMark[]): ReviewMarksSource {
  return { marks: () => marks, onChange: () => () => undefined };
}

const ADA = { author: 'Ada Lovelace', color: '#d9480f' };
const BOB = { author: 'Bob', color: '#1c7ed6' };

/** Comments by two people; Bob's and Ada's second comment overlap on \emph{emphasised}. */
const COMMENTS: readonly ReviewMark[] = [
  { kind: 'comment', id: 'c-title', from: start('A short note'), to: end('A short note'), ...ADA },
  { kind: 'comment', id: 'c-bold', from: start('This is'), to: end('\\emph{emphasised}'), ...BOB },
  { kind: 'comment', id: 'c-emph', from: start('\\emph{emphasised}'), to: end('\\texttt{monospace}'), ...ADA },
];

const LONG_DELETION = String.raw`\item A third point that went on for a long while,
  over two lines of source, before it was cut.`;

/** Tracked insertions and deletions by two authors: two deletions at one position, a long one. */
const SUGGESTIONS: readonly ReviewMark[] = [
  { kind: 'insert', id: 'i-ref', from: start('a reference'), to: end('a reference'), ...ADA },
  { kind: 'insert', id: 'i-second', from: start('Second point.'), to: end('Second point.'), ...BOB },
  { kind: 'delete', id: 'd-plain', from: start('text,'), to: start('text,'), text: 'plain ', ...BOB },
  { kind: 'delete', id: 'd-main', from: end('First point'), to: end('First point'), text: ', the main one', ...ADA },
  { kind: 'delete', id: 'd-only', from: end('First point'), to: end('First point'), text: ' and the only', ...BOB },
  { kind: 'delete', id: 'd-long', from: end('Second point.'), to: end('Second point.'), text: `\n  ${LONG_DELETION}`, ...ADA },
];

/** The editor view inside a story, for play functions that set a selection or run a command. */
function storyView(canvasElement: HTMLElement): EditorView {
  const dom = canvasElement.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('no editor in the story');
  return view;
}

/** Waits until the marks are drawn (the source is read in a microtask after mount). */
async function marksDrawn(canvasElement: HTMLElement): Promise<void> {
  for (let i = 0; i < 50 && !canvasElement.querySelector('[data-review-id], [data-review-ids]'); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

export const ReviewComments: Story = { args: { reviewMarks: staticMarks(COMMENTS) } };

export const ReviewSuggestions: Story = { args: { reviewMarks: staticMarks(SUGGESTIONS) } };

export const ReviewActiveMark: Story = {
  args: { reviewMarks: staticMarks([...COMMENTS, ...SUGGESTIONS.map((m) => (m.id === 'i-ref' ? { ...m, active: true } : m))]) },
};

/** The long deletion reached from the keyboard: the card above it shows its whole text. */
export const ReviewLongDeletionRevealed: Story = {
  args: { reviewMarks: staticMarks(SUGGESTIONS) },
  play: async ({ canvasElement }) => {
    await marksDrawn(canvasElement);
    const view = storyView(canvasElement);
    view.dispatch({ selection: { anchor: end('Second point.') } });
    openMarkAtCursor(view);
    await nextFrame();
  },
};

/**
 * A selection over two lines with the add-comment control beside it, level with the line where
 * the selection started (its anchor), which stays put while the selection grows.
 */
export const ReviewAddComment: Story = {
  args: { reviewMarks: staticMarks(COMMENTS), onAddComment: () => undefined },
  play: async ({ canvasElement }) => {
    await marksDrawn(canvasElement);
    const view = storyView(canvasElement);
    view.dispatch({ selection: { anchor: start('and \\texttt'), head: end('with a reference') } });
    await nextFrame();
  },
};

/** A viewer's editor: marks drawn, no add-comment control even with onAddComment. */
export const ReviewReadOnly: Story = {
  args: { readOnly: true, reviewMarks: staticMarks([...COMMENTS, ...SUGGESTIONS]), onAddComment: () => undefined },
};

const RTL_SAMPLE = String.raw`\documentclass{article}
\usepackage{polyglossia}
\setmainlanguage{hebrew}
\setotherlanguage{arabic}
\begin{document}
שלום עולם, זהו מסמך קצר בעברית.
\section{מבוא}
\textarabic{مرحبا بالعالم، هذا نص قصير.}
\end{document}
`;

/** Where `needle` starts in the right-to-left sample, and the range it covers. */
function rtlRange(needle: string): { from: number; to: number } {
  const i = RTL_SAMPLE.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle} in the right-to-left sample`);
  return { from: i, to: i + needle.length };
}

export const ReviewRightToLeft: Story = {
  args: {
    initialText: RTL_SAMPLE,
    reviewMarks: staticMarks([
      { kind: 'comment', id: 'c-he', ...rtlRange('שלום עולם'), ...ADA },
      { kind: 'insert', id: 'i-he', ...rtlRange('קצר'), ...BOB },
      { kind: 'delete', id: 'd-ar', from: rtlRange('هذا').from, to: rtlRange('هذا').from, text: 'جدا ', ...ADA },
      { kind: 'comment', id: 'c-ar', ...rtlRange('نص قصير'), ...BOB, active: true },
    ]),
  },
};

/**
 * Everything at once: comments, suggestions and an active mark, other people's cursors, the
 * compile's diagnostics and search highlights.
 */
export const ReviewWithEverything: Story = {
  args: {
    remoteCursors: TWO_PEOPLE,
    diagnostics: [
      { line: 11, severity: 'error', message: 'Undefined control sequence.' },
      { line: 21, severity: 'warning', message: 'Overfull \\hbox (1.2pt too wide).' },
    ],
    reviewMarks: staticMarks([...COMMENTS.map((m) => (m.id === 'c-emph' ? { ...m, active: true } : m)), ...SUGGESTIONS]),
    onAddComment: () => undefined,
  },
  play: async ({ canvasElement }) => {
    await marksDrawn(canvasElement);
    const view = storyView(canvasElement);
    openSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'point' })) });
    // Leave the search field, so no caret blinks in the screenshot.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await nextFrame();
  },
};

// ---------------------------------------------------------------------------------------
// Compile tools: a line revealed from the PDF (EditorApi.reveal), held for the screenshot.

/** A place in the PDF led here: the line is ringed and the cursor on it; the focus is not taken. */
export const RevealedLine: Story = {
  args: {
    initialText: longDocument(),
    testRevealDurationMs: Number.POSITIVE_INFINITY,
    onReady: (api) => api.reveal(23, 10),
  },
  play: async () => {
    await nextFrame();
  },
};

/** The same in a viewer's editor, with "show in PDF" offered (it changes nothing). */
export const RevealedLineReadOnly: Story = {
  args: {
    readOnly: true,
    testRevealDurationMs: Number.POSITIVE_INFINITY,
    onShowInPdf: () => undefined,
    onReady: (api) => api.reveal(9),
  },
  play: async () => {
    await nextFrame();
  },
};
