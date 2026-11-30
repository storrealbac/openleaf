import { completionStatus } from '@codemirror/autocomplete';
import { undo, undoDepth } from '@codemirror/commands';
import { Annotation } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { CompletionSource, FormatCommand, FormatState } from '../src/index';
import { mount } from './mount';

/*
 * EditorApi.format for headings, lists, formulas, links and references, and what every
 * command shares: one undo step, the user's edit for a binding, nothing in a read-only
 * editor; and onFormatState. The toggles have their own file (format-toggle.test.tsx).
 *
 * The selection is written into the document: `<` where it starts and `>` where it ends, or
 * `|` for a cursor. Indentation is CodeMirror's default unit, two spaces.
 *
 * Both modes: the commands work on the text only, so these run in the default (source)
 * mode. When the visual mode's `mode` prop is merged, add `{ mode: 'visual' }` to MODES.
 */
const MODES: readonly object[] = [{}];

function place(view: EditorView, marked: string): void {
  let text = marked;
  let anchor: number;
  let head: number;
  const bar = text.indexOf('|');
  if (bar >= 0) {
    text = text.slice(0, bar) + text.slice(bar + 1);
    anchor = head = bar;
  } else {
    anchor = text.indexOf('<');
    text = text.replace('<', '');
    head = text.indexOf('>');
    text = text.replace('>', '');
  }
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor, head } });
}

function shown(view: EditorView): string {
  const { from, to, empty } = view.state.selection.main;
  const doc = view.state.doc.toString();
  return empty ? `${doc.slice(0, from)}|${doc.slice(from)}` : `${doc.slice(0, from)}<${doc.slice(from, to)}>${doc.slice(to)}`;
}

/** [what, command, before, after] */
type Case = [string, FormatCommand, string, string];

const SECTION: FormatCommand = { kind: 'heading', level: 'section' };
const ITEMIZE: FormatCommand = { kind: 'list', list: 'itemize' };
const ENUMERATE: FormatCommand = { kind: 'list', list: 'enumerate' };
const INLINE: FormatCommand = { kind: 'math', display: false };
const DISPLAY: FormatCommand = { kind: 'math', display: true };

const headings: Case[] = [
  ['a plain line becomes a heading of its text', SECTION, 'Intro|', '\\section{Intro|}'],
  ['the indentation stays outside the heading', SECTION, '  In|tro', '  \\section{In|tro}'],
  ['an empty line becomes an empty heading with the cursor in it', SECTION, 'a\n|\nb', 'a\n\\section{|}\nb'],
  ['a selection within a line becomes a heading on a line of its own', SECTION, 'Text <Intro> more', 'Text \n\\section{<Intro>}\n more'],
  ['a heading changes level', { kind: 'heading', level: 'subsection' }, '\\section{In|tro}', '\\subsection{In|tro}'],
  ['a starred heading stays starred', { kind: 'heading', level: 'subsubsection' }, '\\section*{In|tro}', '\\subsubsection*{In|tro}'],
  ['to paragraph', { kind: 'heading', level: 'paragraph' }, '\\section{A|}', '\\paragraph{A|}'],
  ['a chapter becomes a section', SECTION, '\\chapter{A|}', '\\section{A|}'],
  ['text unwraps a heading', { kind: 'heading', level: 'text' }, '\\subsection{In|tro}', 'In|tro'],
  ['text unwraps a heading with a short title', { kind: 'heading', level: 'text' }, '\\section[Short]{Long |title}', 'Long |title'],
  ['the same level changes nothing', SECTION, '\\section{A|}', '\\section{A|}'],
  ['text on a plain line changes nothing', { kind: 'heading', level: 'text' }, 'Pl|ain', 'Pl|ain'],
  ['a list item is not made a heading', SECTION, '\\begin{itemize}\n  \\item O|ne\n\\end{itemize}', '\\begin{itemize}\n  \\item O|ne\n\\end{itemize}'],
  ['a line of a formula is not made a heading', SECTION, '\\begin{equation}\nx|=1\n\\end{equation}', '\\begin{equation}\nx|=1\n\\end{equation}'],
];

const lists: Case[] = [
  ['lines become items', ITEMIZE, '<One\nTwo>', '\\begin{itemize}\n  \\item <One\n  \\item Two>\n\\end{itemize}'],
  ['the cursor line becomes an item, the cursor staying in its text', ITEMIZE, 'O|ne', '\\begin{itemize}\n  \\item O|ne\n\\end{itemize}'],
  ['an empty line becomes an empty item', ENUMERATE, '|', '\\begin{enumerate}\n  \\item |\n\\end{enumerate}'],
  ['blank lines among the selected lines do not become items', ITEMIZE, '<One\n\nTwo>', '\\begin{itemize}\n  \\item <One\n\n  \\item Two>\n\\end{itemize}'],
  ['an indented line keeps its indentation for the list', ITEMIZE, '  <One>', '  \\begin{itemize}\n    \\item <One>\n  \\end{itemize}'],
  ['in a list of that kind: unwrapped', ITEMIZE, '\\begin{itemize}\n  \\item One|\n  \\item Two\n\\end{itemize}', 'One|\nTwo'],
  ['in a list of the other kind: switched', ENUMERATE, '\\begin{itemize}\n  \\item One|\n  \\item Two\n\\end{itemize}', '\\begin{enumerate}\n  \\item One|\n  \\item Two\n\\end{enumerate}'],
  [
    'unwrapping keeps a nested list',
    ITEMIZE,
    '\\begin{itemize}\n  \\item A|\n  \\begin{enumerate}\n    \\item B\n  \\end{enumerate}\n\\end{itemize}',
    'A|\n  \\begin{enumerate}\n    \\item B\n  \\end{enumerate}',
  ],
  [
    'in a nested list of the other kind: only that list is switched',
    ITEMIZE,
    '\\begin{itemize}\n  \\item A\n  \\begin{enumerate}\n    \\item B|\n  \\end{enumerate}\n\\end{itemize}',
    '\\begin{itemize}\n  \\item A\n  \\begin{itemize}\n    \\item B|\n  \\end{itemize}\n\\end{itemize}',
  ],
  ['a heading is not made an item', ITEMIZE, '\\section{A|}', '\\section{A|}'],
  [
    'indent nests the item in a list of the same kind',
    { kind: 'indent' },
    '\\begin{itemize}\n  \\item One\n  \\item Two|\n\\end{itemize}',
    '\\begin{itemize}\n  \\item One\n  \\begin{itemize}\n    \\item Two|\n  \\end{itemize}\n\\end{itemize}',
  ],
  [
    'indent in an enumerate',
    { kind: 'indent' },
    '\\begin{enumerate}\n  \\item One\n  \\item Two|\n\\end{enumerate}',
    '\\begin{enumerate}\n  \\item One\n  \\begin{enumerate}\n    \\item Two|\n  \\end{enumerate}\n\\end{enumerate}',
  ],
  [
    'indent nests several selected items',
    { kind: 'indent' },
    '\\begin{itemize}\n  \\item One\n  \\item <Two\n  \\item Three>\n\\end{itemize}',
    '\\begin{itemize}\n  \\item One\n  \\begin{itemize}\n    \\item <Two\n    \\item Three>\n  \\end{itemize}\n\\end{itemize}',
  ],
  ['indent does nothing on the first item', { kind: 'indent' }, '\\begin{itemize}\n  \\item O|ne\n\\end{itemize}', '\\begin{itemize}\n  \\item O|ne\n\\end{itemize}'],
  ['indent does nothing outside a list', { kind: 'indent' }, 'One|', 'One|'],
  [
    'outdent un-nests the item',
    { kind: 'outdent' },
    '\\begin{itemize}\n  \\item One\n  \\begin{itemize}\n    \\item Two|\n  \\end{itemize}\n\\end{itemize}',
    '\\begin{itemize}\n  \\item One\n  \\item Two|\n\\end{itemize}',
  ],
  [
    'outdent of an item with items after it keeps those nested',
    { kind: 'outdent' },
    '\\begin{itemize}\n  \\item One\n  \\begin{itemize}\n    \\item Two|\n    \\item Three\n  \\end{itemize}\n\\end{itemize}',
    '\\begin{itemize}\n  \\item One\n  \\item Two|\n  \\begin{itemize}\n    \\item Three\n  \\end{itemize}\n\\end{itemize}',
  ],
  ['outdent does nothing at the outermost level', { kind: 'outdent' }, '\\begin{itemize}\n  \\item One|\n\\end{itemize}', '\\begin{itemize}\n  \\item One|\n\\end{itemize}'],
];

const formulas: Case[] = [
  ['inline: \\(…\\) when the document has no formula', INLINE, 'a <x> b', 'a \\(<x>\\) b'],
  ['inline: $…$ when the document writes its formulas so', INLINE, '$y$ and <x>', '$y$ and $<x>$'],
  ['inline: \\(…\\) on a tie', INLINE, '$y$ \\(z\\) <x>', '$y$ \\(z\\) \\(<x>\\)'],
  ['inline: an empty formula with the cursor inside', INLINE, 'a | b', 'a \\(|\\) b'],
  ['display: on lines of its own', DISPLAY, 'Let <x=1> be', 'Let \n\\[<x=1>\\]\n be'],
  ['display: a whole line', DISPLAY, '<x=1>', '\\[<x=1>\\]'],
  ['display: an empty formula with the cursor inside', DISPLAY, '|', '\\[|\\]'],
  ['not inside a formula', INLINE, '$a <b> c$', '$a <b> c$'],
  ['not around a formula', INLINE, '<a $b$ c>', '<a $b$ c>'],
  ['not in a comment', INLINE, '% <x>', '% <x>'],
];

const references: Case[] = [
  ['link: the selection becomes the text, the cursor goes in the address', { kind: 'link' }, 'see <the site>', 'see \\href{|}{the site}'],
  ['link: an empty link', { kind: 'link' }, 'a |', 'a \\href{|}{}'],
  ['link: not around half of a command', { kind: 'link' }, '<a \\textbf{b> c}', '<a \\textbf{b> c}'],
  ['cite: inserted with the cursor inside', { kind: 'cite' }, 'as shown|', 'as shown\\cite{|}'],
  ['ref: after the selection, which stays in the text', { kind: 'ref' }, 'see <this>', 'see this\\ref{|}'],
  ['ref: inside a formula too', { kind: 'ref' }, '$x = |$', '$x = \\ref{|}$'],
  ['cite: not in a comment', { kind: 'cite' }, 'a % |note', 'a % |note'],
];

describe.each(MODES)('format (%o)', (mode) => {
  it.each([...headings, ...lists, ...formulas, ...references])('%s', async (_what, command, before, after) => {
    const { view, api } = await mount({ ...mode, initialText: '' });
    place(view, before);
    api().format(command);
    expect(shown(view)).toBe(after);
  });
});

describe('format: cite and ref open the completion list', () => {
  const source: CompletionSource = {
    labels: () => [{ label: 'sec:intro' }, { label: 'fig:plot' }],
    citations: () => [{ label: 'knuth84', detail: 'Knuth 1984' }],
    files: () => [],
  };

  it.each([
    ['ref', { kind: 'ref' } as FormatCommand, 'sec:intro'],
    ['cite', { kind: 'cite' } as FormatCommand, 'knuth84'],
  ])('%s opens the list of its argument, with the focus in the editor', async (_name, command, first) => {
    const { view, api } = await mount({ initialText: 'See ', completion: source });
    view.dispatch({ selection: { anchor: 4 } });
    api().format(command);
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(view.hasFocus).toBe(true);
    expect(document.querySelector('.cm-tooltip-autocomplete')?.textContent ?? '').toContain(first);
  });

  it('opens no list without a completion source', async () => {
    const { view, api } = await mount({ initialText: 'See ' });
    view.dispatch({ selection: { anchor: 4 } });
    api().format({ kind: 'ref' });
    await new Promise((r) => setTimeout(r, 200));
    expect(view.state.doc.toString()).toBe('See \\ref{}');
    expect(completionStatus(view.state)).toBeNull();
  });

  it('the other commands close a list that is open', async () => {
    const { view, api } = await mount({ initialText: 'See ', completion: source });
    view.dispatch({ selection: { anchor: 4 } });
    api().format({ kind: 'ref' });
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    api().format({ kind: 'bold' });
    await new Promise((r) => setTimeout(r, 200));
    expect(completionStatus(view.state)).toBeNull();
  });
});

const EVERY: FormatCommand[] = [
  { kind: 'bold' }, { kind: 'italic' }, { kind: 'underline' }, { kind: 'monospace' },
  { kind: 'heading', level: 'section' }, { kind: 'heading', level: 'text' },
  { kind: 'list', list: 'itemize' }, { kind: 'list', list: 'enumerate' }, { kind: 'indent' }, { kind: 'outdent' },
  { kind: 'math', display: false }, { kind: 'math', display: true }, { kind: 'link' }, { kind: 'cite' }, { kind: 'ref' },
];

describe('format: read-only', () => {
  it.each(EVERY.map((c) => [JSON.stringify(c), c] as const))('%s does nothing in a read-only editor', async (_name, command) => {
    const text = '\\section{A}\n\\begin{itemize}\n  \\item One\n  \\item Two\n\\end{itemize}';
    const { view, api } = await mount({ initialText: text, readOnly: true });
    // The cursor in the second item, with "Two" selected.
    const two = text.indexOf('Two');
    view.dispatch({ selection: { anchor: two, head: two + 3 } });
    api().format(command);
    expect(view.state.doc.toString()).toBe(text);
  });

  it('does nothing in a read-only editor with a binding, whose peers’ changes still arrive', async () => {
    const { view, api } = await mount({ binding: ViewPlugin.define(() => ({})), readOnly: true });
    view.dispatch({ changes: { from: 0, insert: 'peer text' }, selection: { anchor: 0, head: 4 } });
    for (const command of EVERY) api().format(command);
    expect(view.state.doc.toString()).toBe('peer text');
  });

  it('works again once the editor is editable', async () => {
    const { view, api, rerender } = await mount({ initialText: 'a b c', readOnly: true });
    view.dispatch({ selection: { anchor: 2, head: 3 } });
    api().format({ kind: 'bold' });
    expect(view.state.doc.toString()).toBe('a b c');
    await rerender({ readOnly: false });
    api().format({ kind: 'bold' });
    expect(view.state.doc.toString()).toBe('a \\textbf{b} c');
  });
});

describe('format: one undo step', () => {
  it.each(EVERY.map((c) => [JSON.stringify(c), c] as const))('%s is one undo step', async (_name, command) => {
    const text = 'One two\n\\begin{itemize}\n  \\item A\n  \\item B\n\\end{itemize}';
    const { view, api } = await mount({ initialText: text });
    // On "B", the second item (so indent has an item before it).
    const b = text.indexOf('B');
    view.dispatch({ selection: { anchor: b, head: b + 1 } });
    const depth = undoDepth(view.state);
    api().format(command);
    const after = view.state.doc.toString();
    if (after === text) return; // outdent at the outermost level: nothing to undo
    expect(undoDepth(view.state)).toBe(depth + 1);
    undo(view);
    expect(view.state.doc.toString()).toBe(text);
  });

  it('is not joined with the typing before or after it', async () => {
    const { view, api, textbox } = await mount({ initialText: '' });
    await textbox.click();
    await userEvent.keyboard('ab');
    api().format({ kind: 'bold' });
    await userEvent.keyboard('c');
    expect(view.state.doc.toString()).toBe('ab\\textbf{c}');
    undo(view);
    expect(view.state.doc.toString()).toBe('ab\\textbf{}');
    undo(view);
    expect(view.state.doc.toString()).toBe('ab');
    undo(view);
    expect(view.state.doc.toString()).toBe('');
  });
});

describe('format: the user’s edit for a collaboration binding', () => {
  /** As @lib/collab-yjs's binding: every change not from the shared text is the user's, written and (with track changes) suggested. */
  function trackingBinding(text: string) {
    const fromShared = Annotation.define<true>();
    const written: { inserted: string; deleted: number; user: boolean }[] = [];
    const extension = ViewPlugin.define((view) => {
      queueMicrotask(() => view.dispatch({ changes: { from: 0, insert: text }, annotations: fromShared.of(true) }));
      return {
        update(u: ViewUpdate) {
          if (!u.docChanged || u.transactions[0]?.annotation(fromShared)) return;
          const user = u.transactions.every((tr) => tr.isUserEvent('input.format'));
          u.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => written.push({ inserted: inserted.toString(), deleted: toA - fromA, user }));
        },
      };
    });
    return { extension, written };
  }

  const ins = (inserted: string) => ({ inserted, deleted: 0, user: true });
  const del = (deleted: number) => ({ inserted: '', deleted, user: true });

  it.each([
    ['bold', { kind: 'bold' } as FormatCommand, 'word', [0, 4], [ins('\\textbf{'), ins('}')]],
    ['bold removed', { kind: 'bold' } as FormatCommand, '\\textbf{word}', [8, 12], [del(8), del(1)]],
    ['split', { kind: 'bold' } as FormatCommand, '\\textbf{a b c}', [10, 11], [ins('}'), ins('\\textbf{')]],
    ['italic', { kind: 'italic' } as FormatCommand, 'word', [0, 4], [ins('\\textit{'), ins('}')]],
    ['heading', { kind: 'heading', level: 'section' } as FormatCommand, 'word', [2, 2], [ins('\\section{'), ins('}')]],
    ['heading removed', { kind: 'heading', level: 'text' } as FormatCommand, '\\section{word}', [10, 10], [del(9), del(1)]],
    ['list', { kind: 'list', list: 'itemize' } as FormatCommand, 'word', [2, 2], [ins('\\begin{itemize}\n  \\item '), ins('\n\\end{itemize}')]],
    ['math', { kind: 'math', display: false } as FormatCommand, 'word', [0, 4], [ins('\\('), ins('\\)')]],
    ['link', { kind: 'link' } as FormatCommand, 'word', [0, 4], [ins('\\href{}{'), ins('}')]],
    ['cite', { kind: 'cite' } as FormatCommand, 'word', [4, 4], [ins('\\cite{}')]],
  ] as const)('%s: written as the user’s, only the markup', async (_name, command, text, [anchor, head], expected) => {
    const binding = trackingBinding(text);
    const { view, api } = await mount({ binding: binding.extension });
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe(text));
    view.dispatch({ selection: { anchor, head } });
    api().format(command);
    expect(binding.written).toEqual(expected);
  });
});

describe('onFormatState', () => {
  const TEXT = [
    '\\section{Intro}',
    'Some \\textbf{bold} and \\textit{it} and \\emph{em}.',
    '\\begin{itemize}',
    '  \\item One',
    '  \\begin{enumerate}',
    '    \\item Two',
    '  \\end{enumerate}',
    '\\end{itemize}',
    '\\subsubsection*{Deep}',
    '\\chapter{C}',
  ].join('\n');
  const at = (word: string, offset = 1) => TEXT.indexOf(word) + offset;
  const state = (s: Partial<FormatState>): FormatState => ({ bold: false, italic: false, heading: 'text', list: null, ...s });

  it('reports the state at the cursor once at start and then when it changes', async () => {
    const states: FormatState[] = [];
    const { view } = await mount({ initialText: TEXT, onFormatState: (s) => states.push(s) });
    // At the start of the text: in \section's name.
    expect(states).toEqual([state({ heading: 'section' })]);
    const places: [number, FormatState][] = [
      [at('Intro'), state({ heading: 'section' })],
      [at('Some'), state({})],
      [at('bold'), state({ bold: true })],
      [at('{it}', 2), state({ italic: true })],
      [at('{em}', 2), state({ italic: true })],
      [at('One'), state({ list: 'itemize' })],
      [at('Two'), state({ list: 'enumerate' })],
      [at('Deep'), state({ heading: 'subsubsection' })],
      [at('{C}', 1), state({ heading: null })],
    ];
    for (const [pos, expected] of places) {
      view.dispatch({ selection: { anchor: pos } });
      expect(states.at(-1)).toEqual(expected);
    }
  });

  it('is not called when the state stays the same', async () => {
    const states: FormatState[] = [];
    const { view } = await mount({ initialText: TEXT, onFormatState: (s) => states.push(s) });
    view.dispatch({ selection: { anchor: at('bold') } });
    const count = states.length;
    view.dispatch({ selection: { anchor: at('bold', 2) } });
    view.dispatch({ selection: { anchor: at('bold', 3) } });
    view.dispatch({ changes: { from: at('bold', 2), insert: 'x' } });
    expect(states.length).toBe(count);
  });

  it('follows a command: bold on, then off', async () => {
    const states: FormatState[] = [];
    const { view, api } = await mount({ initialText: 'a b c', onFormatState: (s) => states.push(s) });
    view.dispatch({ selection: { anchor: 2, head: 3 } });
    api().format({ kind: 'bold' });
    expect(states.at(-1)).toEqual(state({ bold: true }));
    api().format({ kind: 'bold' });
    expect(states.at(-1)).toEqual(state({}));
  });

  it('shows bold for a selection of a whole bold command, and not for a half bold one', async () => {
    const states: FormatState[] = [];
    const { view } = await mount({ initialText: 'a \\textbf{b} c', onFormatState: (s) => states.push(s) });
    view.dispatch({ selection: { anchor: 2, head: 12 } });
    expect(states.at(-1)?.bold).toBe(true);
    view.dispatch({ selection: { anchor: 0, head: 11 } });
    expect(states.at(-1)?.bold).toBe(false);
  });
});
