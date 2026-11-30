import { startCompletion } from '@codemirror/autocomplete';
import { openSearchPanel, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { getCM, Vim } from '@replit/codemirror-vim';
import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  LatexEditor,
  type CompletionSource,
  type RemoteCursor,
  type RemoteCursorSource,
  type ReviewMark,
  type ReviewMarksSource,
  type SpellingSource,
} from './LatexEditor';
import { openMarkAtCursor } from './review-marks';
import { openMenuAtCursor } from './spelling';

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

// ---------------------------------------------------------------------------------------
// Editor aids (M4e): completion of labels, keys and files, Vim and Emacs, size and wrapping.

/** A project as the app's index would report it. */
const PROJECT: CompletionSource = {
  labels: () => [
    { label: 'sec:intro', detail: 'Introduction' },
    { label: 'sec:result', detail: 'Result' },
    { label: 'eq:euler', detail: 'e^{i\\pi} + 1 = 0' },
    { label: 'fig:setup', detail: 'The experimental setup, seen from above' },
  ],
  citations: () => [
    { label: 'knuth84', detail: 'Knuth, 1984. The TeXbook', info: 'Addison-Wesley, Reading, Massachusetts.' },
    { label: 'lamport94', detail: 'Lamport, 1994. LaTeX: A Document Preparation System' },
    { label: 'goossens04', detail: 'Mittelbach, Goossens, 2004. The LaTeX Companion' },
    { label: 'oetiker21', detail: 'Oetiker et al., 2021. The Not So Short Introduction to LaTeX' },
  ],
  files: (kind) =>
    kind === 'graphics'
      ? [{ label: 'figures/setup.pdf' }, { label: 'figures/plot.png' }, { label: 'logo.jpg' }]
      : kind === 'tex'
        ? [{ label: 'chapters/intro.tex' }, { label: 'chapters/method.tex' }, { label: 'appendix.tex' }]
        : [{ label: 'refs.bib' }],
};

/** Waits until the completion list is drawn (the sources are asked after a short delay). */
async function listDrawn(canvasElement: HTMLElement): Promise<void> {
  for (let i = 0; i < 100 && !canvasElement.querySelector('.cm-tooltip-autocomplete [role=option]'); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  await nextFrame();
}

/** Puts the cursor at the end of `needle` in the text, focuses the editor and opens the list there. */
function completeAfter(needle: string): Story['play'] {
  return async ({ canvasElement }) => {
    const view = storyView(canvasElement);
    const pos = view.state.doc.toString().indexOf(needle) + needle.length;
    view.dispatch({ selection: { anchor: pos } });
    view.focus();
    startCompletion(view);
    await listDrawn(canvasElement);
  };
}

const COMPLETION_SAMPLE = String.raw`\documentclass{article}
\usepackage{graphicx}
\addbibresource{refs.bib}
\begin{document}
\section{Introduction}\label{sec:intro}
As shown in Section~\ref{}, the result follows.
Earlier work \cite[see][p.~3]{knuth84,} covers the basics.
\begin{figure}
  \includegraphics[width=0.5\textwidth]{}
\end{figure}
\input{}
\end{document}
`;

/** After `\ref{`: each label with the heading or caption it belongs to. */
export const CompletionLabels: Story = {
  args: { initialText: COMPLETION_SAMPLE, completion: PROJECT },
  play: completeAfter('Section~\\ref{'),
};

/** After a comma in `\cite[see][p.~3]{knuth84,`: each key with its author, year and title. */
export const CompletionCitations: Story = {
  args: { initialText: COMPLETION_SAMPLE, completion: PROJECT },
  play: completeAfter('{knuth84,'),
};

/** After `\includegraphics[...]{`: the project's images, with their extension. */
export const CompletionFiles: Story = {
  args: { initialText: COMPLETION_SAMPLE, completion: PROJECT },
  play: completeAfter('\\textwidth]{'),
};

/** After `\input{`: the project's .tex files, without the extension LaTeX adds itself. */
export const CompletionTexFiles: Story = {
  args: { initialText: COMPLETION_SAMPLE, completion: PROJECT },
  play: completeAfter('\\input{'),
};

/** Focuses the editor with the cursor at the start of `needle`. */
async function focusAt(canvasElement: HTMLElement, needle: string): Promise<EditorView> {
  const view = storyView(canvasElement);
  view.dispatch({ selection: { anchor: Math.max(0, view.state.doc.toString().indexOf(needle)) } });
  view.focus();
  await nextFrame();
  return view;
}

/** Vim in normal mode: the block cursor, and the mode line below the text. */
export const VimNormalMode: Story = {
  args: { keyBindings: 'vim' },
  play: async ({ canvasElement }) => {
    await focusAt(canvasElement, 'emphasised');
  },
};

/** Vim in insert mode, after `i`: the mode line says so. */
export const VimInsertMode: Story = {
  args: { keyBindings: 'vim' },
  play: async ({ canvasElement }) => {
    const view = await focusAt(canvasElement, 'emphasised');
    const cm = getCM(view);
    if (cm) Vim.handleKey(cm, 'i', 'user');
    await nextFrame();
  },
};

/** Vim's command line, after `:` and a command typed. */
export const VimCommandLine: Story = {
  args: { keyBindings: 'vim' },
  play: async ({ canvasElement }) => {
    const view = await focusAt(canvasElement, 'emphasised');
    const cm = getCM(view);
    if (cm) Vim.handleKey(cm, ':', 'user');
    await nextFrame();
    const input = canvasElement.querySelector<HTMLInputElement>('.cm-vim-panel input');
    if (input) input.value = '%s/point/item/g';
    await nextFrame();
  },
};

/** Emacs with a region selected, as C-Space and two M-f leave it. */
export const Emacs: Story = {
  args: { keyBindings: 'emacs' },
  play: async ({ canvasElement }) => {
    const view = await focusAt(canvasElement, 'emphasised');
    view.dispatch({ selection: { anchor: start('emphasised'), head: end('emphasised} and') } });
    await nextFrame();
  },
};

/** A large font with wrapping off: long lines run past the right edge and scroll sideways. */
export const LargeFontNoWrap: Story = {
  args: { initialText: longDocument(), fontSize: 22, lineWrapping: false },
};

/**
 * Everything at a large size: comments and suggestions, an active mark, other people's
 * cursors, diagnostics, a revealed line and the add-comment control beside a selection.
 */
export const LargeFontWithEverything: Story = {
  args: {
    fontSize: 24,
    remoteCursors: TWO_PEOPLE,
    diagnostics: [
      { line: 11, severity: 'error', message: 'Undefined control sequence.' },
      { line: 12, severity: 'warning', message: 'Citation `knuth84` undefined.' },
    ],
    reviewMarks: staticMarks([...COMMENTS.map((m) => (m.id === 'c-emph' ? { ...m, active: true } : m)), ...SUGGESTIONS]),
    onAddComment: () => undefined,
    testRevealDurationMs: Number.POSITIVE_INFINITY,
    onReady: (api) => api.reveal(9),
  },
  play: async ({ canvasElement }) => {
    await marksDrawn(canvasElement);
    const view = storyView(canvasElement);
    view.dispatch({ selection: { anchor: start('This is'), head: end('This is \\textbf{bold}') } });
    await nextFrame();
  },
};

// ---------------------------------------------------------------------------------------
// Spell check (M4f): misspellings marked from a SpellingSource, and the menu on one.

const SPELL_SAMPLE = String.raw`\documentclass{article}
\begin{document}
\section{Introdution}
This is teh first paragraph, with a mistkae in it and
a reference to Section~\ref{sec:resultz} that is not checked.

\section{Results}
We recieve the data and \emph{analyse} it in one langauge.
% teh comments are not checked either.
\end{document}
`;

const SPELL_WRONG = new Set(['Introdution', 'teh', 'mistkae', 'recieve', 'langauge']);
const SPELL_SUGGESTIONS: Record<string, readonly string[]> = {
  Introdution: ['Introduction', 'Introductions'],
  teh: ['the', 'ten', 'tech', 'eh', 'Te'],
  mistkae: ['mistake', 'mistakes'],
  recieve: ['receive', 'relieve', 'reprieve'],
  langauge: ['language', 'languages'],
};

/** A stand-in for the session's spelling (the app wires the Hunspell worker). */
function storySpelling(suggest: 'list' | 'none' | 'loading'): SpellingSource {
  return {
    key: 'en-US',
    check: (words) => Promise.resolve(words.map((w) => !SPELL_WRONG.has(w))),
    suggest: (word) =>
      suggest === 'loading' ? new Promise<readonly string[]>(() => undefined) : Promise.resolve(suggest === 'none' ? [] : (SPELL_SUGGESTIONS[word] ?? [])),
    learn: () => undefined,
  };
}
const SPELLING = storySpelling('list');
const SPELLING_NONE = storySpelling('none');
const SPELLING_LOADING = storySpelling('loading');

/** Where `needle` starts in the spell-check sample. */
function spellStart(needle: string): number {
  const i = SPELL_SAMPLE.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle} in the spell-check sample`);
  return i;
}

/** Waits until every misspelling of the sample is marked (opening a file checks at once). */
async function misspellingsDrawn(canvasElement: HTMLElement): Promise<void> {
  for (let i = 0; i < 100 && canvasElement.querySelectorAll('.cm-spellingError').length < SPELL_WRONG.size; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  await nextFrame();
}

/** Opens the menu on `word` from the keyboard (as Mod-. does) and waits for its items. */
function menuOn(word: string, itemsExpected: boolean): Story['play'] {
  return async ({ canvasElement }) => {
    await misspellingsDrawn(canvasElement);
    const view = storyView(canvasElement);
    view.dispatch({ selection: { anchor: spellStart(word) + 1 } });
    view.focus();
    openMenuAtCursor(view);
    const ready = itemsExpected ? '[role="menu"] [role="menuitem"]:not([aria-disabled="true"])' : '[role="menu"]';
    for (let i = 0; i < 100 && !document.querySelector(ready); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await nextFrame();
  };
}

/**
 * The menu is not modal, so the editor's live region (which says the word and the number of
 * suggestions) stays readable. A menu of the UI kit that is not modal and is in a portal gets
 * Base UI's focus guards: empty spans with tabindex 0 and aria-hidden that hand the focus on at
 * once (the floating-ui pattern), which axe's aria-hidden-focus rule reports. Only those spans
 * are left out of the check; the menu itself is checked.
 */
const MENU_A11Y = { a11y: { context: { exclude: ['[data-base-ui-focus-guard]'] } } };

/** Misspellings in the running text; the label, the comment and the command are not marked. */
export const SpellingMarks: Story = {
  args: { initialText: SPELL_SAMPLE, spelling: SPELLING },
  play: async ({ canvasElement }) => {
    await misspellingsDrawn(canvasElement);
  },
};

/** The menu on a misspelling: its suggestions, then "Add to my words". */
export const SpellingMenuSuggestions: Story = {
  parameters: MENU_A11Y,
  args: { initialText: SPELL_SAMPLE, spelling: SPELLING },
  play: menuOn('teh', true),
};

/** A word the dictionary has nothing for. */
export const SpellingMenuNoSuggestions: Story = {
  parameters: MENU_A11Y,
  args: { initialText: SPELL_SAMPLE, spelling: SPELLING_NONE },
  play: menuOn('mistkae', false),
};

/** While the suggestions are being fetched. */
export const SpellingMenuLoading: Story = {
  parameters: MENU_A11Y,
  args: { initialText: SPELL_SAMPLE, spelling: SPELLING_LOADING },
  play: menuOn('recieve', false),
};

/** A large font with wrapping off, the menu open on a misspelling. */
export const SpellingLargeFontNoWrap: Story = {
  parameters: MENU_A11Y,
  args: { initialText: SPELL_SAMPLE, spelling: SPELLING, fontSize: 24, lineWrapping: false },
  play: menuOn('langauge', true),
};

/** A misspelling inside a tracked insertion, one across a comment, and a deletion beside one: every mark stays visible. */
export const SpellingWithReviewMarks: Story = {
  args: {
    initialText: SPELL_SAMPLE,
    spelling: SPELLING,
    reviewMarks: staticMarks([
      { kind: 'insert', id: 'i-teh', from: spellStart('is teh'), to: spellStart('first'), ...ADA },
      { kind: 'comment', id: 'c-mistkae', from: spellStart('a mistkae'), to: spellStart('in it and'), ...BOB },
      { kind: 'delete', id: 'd-recieve', from: spellStart('recieve'), to: spellStart('recieve'), text: 'always ', ...ADA },
    ]),
  },
  play: async ({ canvasElement }) => {
    await marksDrawn(canvasElement);
    await misspellingsDrawn(canvasElement);
  },
};

/** A collaborator's caret at the end of a misspelling, and another's selection over one. */
export const SpellingNextToCollaborators: Story = {
  args: {
    initialText: SPELL_SAMPLE,
    spelling: SPELLING,
    remoteCursors: staticCursors([
      { id: 'ada', name: 'Ada Lovelace', color: '#d9480f', anchor: spellStart('teh') + 3, head: spellStart('teh') + 3 },
      { id: 'bob', name: 'Bob', color: '#1c7ed6', anchor: spellStart('recieve'), head: spellStart('the data') },
    ]),
  },
  play: async ({ canvasElement }) => {
    await misspellingsDrawn(canvasElement);
  },
};
