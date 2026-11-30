import type { Meta, StoryObj } from '@storybook/react-vite';
import { LatexEditor, type RemoteCursor, type RemoteCursorSource } from './LatexEditor';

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
