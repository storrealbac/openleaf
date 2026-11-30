import type { Meta, StoryObj } from '@storybook/react-vite';
import { DiffView } from './DiffView';

// Fixed texts only: no dates, no random content, no animation, so screenshots are stable.
// Light and dark follow the Storybook theme toolbar (a `dark` class on <html>), as in the app.

const BEFORE = String.raw`\documentclass{article}
\usepackage{amsmath}
\title{A short note}
\author{Ada Lovelace}

\begin{document}
\maketitle

\section{Introduction}
% A comment explains the next paragraph.
This is \textbf{bold} and \emph{emphasised} text.

\section{Result}\label{sec:result}
\begin{equation}
  e^{i\pi} + 1 = 0
\end{equation}
\end{document}
`;

const AFTER = String.raw`\documentclass{article}
\usepackage{amsmath}
\title{A shorter note}
\author{Ada Lovelace}

\begin{document}
\maketitle

\section{Introduction}
% A comment explains the next paragraph.
This is \textbf{bold}, \emph{emphasised} and \texttt{monospace} text,
with a reference to Section~\ref{sec:result}.

\section{Result}\label{sec:result}
\begin{equation}
  e^{i\pi} + 1 = 0
\end{equation}
\end{document}
`;

/** A book of 12 chapters; `edited` chapters get a changed first paragraph. */
function book(edited: readonly number[]): string {
  const parts = [String.raw`\documentclass{book}`, String.raw`\begin{document}`];
  for (let chapter = 1; chapter <= 12; chapter++) {
    parts.push(String.raw`\chapter{Chapter ${chapter}}`);
    for (let p = 1; p <= 4; p++) {
      const changed = p === 1 && edited.includes(chapter);
      parts.push(
        changed
          ? `Paragraph ${p} of chapter ${chapter}, rewritten in the second version.`
          : `Paragraph ${p} of chapter ${chapter}.`,
        String.raw`\[ \sum_{k=1}^{${p}} k = \frac{${p}(${p}+1)}{2} \]`,
        '',
      );
    }
  }
  parts.push(String.raw`\end{document}`);
  return parts.join('\n') + '\n';
}

const RTL_BEFORE = String.raw`\documentclass{article}
\usepackage{polyglossia}
\setmainlanguage{hebrew}
\setotherlanguage{arabic}
\begin{document}
שלום עולם, זו הפסקה הראשונה.
\textarabic{مرحبا بالعالم، هذه هي الفقرة الأولى.}
\end{document}
`;

const RTL_AFTER = String.raw`\documentclass{article}
\usepackage{polyglossia}
\setmainlanguage{hebrew}
\setotherlanguage{arabic}
\begin{document}
שלום עולם, זו הפסקה הראשונה והמתוקנת.
\textarabic{مرحبا بالعالم، هذه هي الفقرة الثانية.}
\end{document}
`;

const meta = {
  title: 'Editor/DiffView',
  component: DiffView,
  args: {
    before: BEFORE,
    after: AFTER,
    beforeLabel: 'Version of 3 November, 10:12',
    afterLabel: 'Current version',
    mode: 'unified',
    language: 'latex',
  },
  render: (args) => (
    <div style={{ height: 520, display: 'flex' }} className="overflow-hidden rounded-lg border">
      <DiffView {...args} />
    </div>
  ),
} satisfies Meta<typeof DiffView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SmallChange: Story = {};

export const LongFileCollapsed: Story = { args: { before: book([]), after: book([3, 9]) } };

export const NewFile: Story = { args: { before: '', after: AFTER, beforeLabel: 'Version of 3 November, 10:12' } };

export const RemovedFile: Story = { args: { before: BEFORE, after: '' } };

export const NoChange: Story = { args: { after: BEFORE } };

export const SideBySide: Story = { args: { mode: 'side-by-side' } };

export const SideBySideLongFile: Story = { args: { mode: 'side-by-side', before: book([]), after: book([3, 9]) } };

export const RightToLeft: Story = { args: { before: RTL_BEFORE, after: RTL_AFTER } };

export const BibTeX: Story = {
  args: {
    language: 'bibtex',
    before: '@book{knuth84,\n  author = {Donald E. Knuth},\n  title = {The {\\TeX}book},\n  year = 1984,\n}\n',
    after: '@book{knuth84,\n  author = {Donald E. Knuth},\n  title = {The {\\TeX}book},\n  publisher = {Addison-Wesley},\n  year = 1986,\n}\n',
  },
};
