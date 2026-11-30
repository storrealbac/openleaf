import { closeCompletion, completionStatus, startCompletion } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, Prec, type ChangeSpec, type EditorState, type Extension, type SelectionRange, type TransactionSpec } from '@codemirror/state';
import { keymap, ViewPlugin, type EditorView, type KeyBinding } from '@codemirror/view';
import { argumentAt, completionSourceFacet } from './completion';
import { indentItems, listKindAt, outdentItems, toggleList } from './format-lists';
import { headingLevelAt, HEADING_LEVELS, setHeadingLevel } from './format-sections';
import { isFormatted, toggleRange, type ToggleKind } from './format-toggle';
import { FORMULAS, STRUCTURE, wrappable } from './format-tree';
import type { KeyBindings } from './key-bindings';

/*
 * The formatting toolbar's commands (EditorApi.format), the state it shows (onFormatState),
 * and Mod-b and Mod-i. They work on the text, so the same in source and in visual mode.
 *
 * Bold, italic, underline and monospace (format-toggle.ts), headings (format-sections.ts)
 * and lists (format-lists.ts) are adapted from Overleaf; each of those files says from where.
 * This file (math, link, cite and ref, the state, the keys and the dispatch) is written afresh.
 *
 * Every command is one transaction, for every selection range at once:
 * - the user's edit (user event `input.format`): a collaboration binding writes it as the
 *   user's, a suggestion while track changes is on; the read-only filter refuses it; not
 *   typing, so it opens no completion list by itself;
 * - one undo step of its own (isolateHistory), as EditorApi.insert;
 * - nothing at all in a read-only editor;
 * - never a broken document: a command is only put around a range whose braces balance and
 *   that cuts no command, group, environment, formula or comment in two, and never around a
 *   paragraph break (format-tree.ts `wrappable`); where that does not hold the range is left
 *   as it is (bold across paragraphs is the exception: applied per paragraph).
 */

export type FormatCommand =
  | { kind: 'bold' } | { kind: 'italic' } | { kind: 'underline' } | { kind: 'monospace' }
  | { kind: 'heading'; level: 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' }
  | { kind: 'list'; list: 'itemize' | 'enumerate' } | { kind: 'indent' } | { kind: 'outdent' }
  | { kind: 'math'; display: boolean } | { kind: 'link' } | { kind: 'cite' } | { kind: 'ref' };
export interface FormatState { bold: boolean; italic: boolean; heading: 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' | null; list: 'itemize' | 'enumerate' | null }

/**
 * The keys of the formatting commands: Mod-b bold, Mod-i italic (Ctrl on Linux and Windows,
 * Cmd on macOS). They come before CodeMirror's own Mod-i (select the parent syntax node).
 */
export const formatKeys = { bold: 'Mod-b', italic: 'Mod-i' } as const;

/**
 * The format keys a key-binding mode keeps for itself inside the editor (its handler runs
 * before every keymap), on Linux and Windows where Mod is Ctrl; on macOS Mod is Cmd, which
 * neither mode binds. The toolbar and the command palette still format there.
 * - Vim: in normal and visual mode Ctrl-b scrolls a page up and Ctrl-i goes forward in the
 *   jump list; in insert mode both format.
 * - Emacs: C-b moves back a character; C-i is free and formats italic.
 */
export const formatKeyCollisions: Readonly<Record<KeyBindings, readonly string[]>> = {
  default: [],
  vim: ['Mod-b', 'Mod-i'],
  emacs: ['Mod-b'],
};

type RangeResult = { range: SelectionRange; changes?: ChangeSpec };

/**
 * How the document writes inline formulas: `$…$` when it has more of those than of `\(…\)`,
 * `\(…\)` otherwise (also in a document with none, as Overleaf's toolbar does). Display
 * formulas are always `\[…\]`: `$$…$$` is plain TeX, which LaTeX does not support.
 */
export function inlineMathDelimiters(state: EditorState): readonly [string, string] {
  let dollars = 0;
  let parens = 0;
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === 'DollarMath') {
        if (ref.node.getChild('InlineMath')) dollars++;
        return false;
      }
      if (ref.name === 'ParenMath') {
        parens++;
        return false;
      }
      return undefined;
    },
  });
  return dollars > parens ? ['$', '$'] : ['\\(', '\\)'];
}

/** The selection wrapped in a formula, or an empty one with the cursor inside; the selection stays on the same text. */
function mathRange(state: EditorState, range: SelectionRange, display: boolean, inline: readonly [string, string]): RangeResult {
  if (!wrappable(state, range.from, range.to, { forbid: [...STRUCTURE, ...FORMULAS] })) return { range };
  let [open, close] = display ? ['\\[', '\\]'] : inline;
  if (display) {
    // On lines of its own: a line break before and after, where there is text beside it.
    if (state.sliceDoc(state.doc.lineAt(range.from).from, range.from).trim() !== '') open = `\n${open}`;
    if (state.sliceDoc(range.to, state.doc.lineAt(range.to).to).trim() !== '') close = `${close}\n`;
  }
  return {
    changes: around(range, open, close),
    range: EditorSelection.range(range.anchor + open.length, range.head + open.length),
  };
}

/** `open` before the range and `close` after it: two insertions (one for an empty range), so track changes shows only them. */
function around(range: SelectionRange, open: string, close: string): ChangeSpec {
  if (range.empty) return { from: range.from, insert: `${open}${close}` };
  return [
    { from: range.from, insert: open },
    { from: range.to, insert: close },
  ];
}

/** `\href{}{selection}`, with the cursor in the address. */
function linkRange(state: EditorState, range: SelectionRange): RangeResult {
  if (!wrappable(state, range.from, range.to, { forbid: STRUCTURE })) return { range };
  return {
    changes: around(range, '\\href{}{', '}'),
    range: EditorSelection.cursor(range.from + '\\href{'.length),
  };
}

/** `\cite{}` or `\ref{}` after the selection (which stays in the text), with the cursor in the braces. */
function referenceRange(state: EditorState, range: SelectionRange, command: '\\cite' | '\\ref'): RangeResult {
  const pos = range.to;
  if (!wrappable(state, pos, pos, { inMath: true })) return { range };
  return {
    changes: { from: pos, insert: `${command}{}` },
    range: EditorSelection.cursor(pos + command.length + 1),
  };
}

/** The transaction for `command`, or null when it changes nothing (or is not a command). */
export function formatTransaction(state: EditorState, command: FormatCommand): TransactionSpec | null {
  if (typeof command !== 'object' || command === null) return null;
  let each: ((range: SelectionRange) => RangeResult) | null = null;
  const done = new Set<number>();
  switch (command.kind) {
    case 'bold':
    case 'italic':
    case 'underline':
    case 'monospace': {
      const kind: ToggleKind = command.kind;
      each = (range) => {
        const toggled = toggleRange(state, range, kind);
        return { range: toggled.range, changes: toggled.edits };
      };
      break;
    }
    case 'heading': {
      const level = HEADING_LEVELS.find((l) => l === command.level);
      if (level) each = (range) => setHeadingLevel(state, range, level, done);
      break;
    }
    case 'list':
      if (command.list === 'itemize' || command.list === 'enumerate') {
        const list = command.list;
        each = (range) => toggleList(state, range, list, done);
      }
      break;
    case 'indent':
      each = (range) => indentItems(state, range, done);
      break;
    case 'outdent':
      each = (range) => outdentItems(state, range, done);
      break;
    case 'math': {
      const inline = inlineMathDelimiters(state);
      const display = command.display === true;
      each = (range) => mathRange(state, range, display, inline);
      break;
    }
    case 'link':
      each = (range) => linkRange(state, range);
      break;
    case 'cite':
    case 'ref': {
      const name = command.kind === 'cite' ? '\\cite' : '\\ref';
      each = (range) => referenceRange(state, range, name);
      break;
    }
    default:
      break;
  }
  if (!each) return null;
  const spec = state.changeByRange(each);
  if (spec.changes.empty && spec.selection.eq(state.selection)) return null;
  return spec;
}

/**
 * EditorApi.format: runs `command` on every selection range as one transaction (see the top
 * of this file). `\cite{}` and `\ref{}` then open the completion list of labels or keys when
 * the editor has a completion source, taking the focus for it (a list needs the keyboard);
 * the other commands leave the focus where it is and close a list that is open.
 */
export function runFormat(view: EditorView, command: FormatCommand): void {
  if (view.state.readOnly) return;
  const reference = command?.kind === 'cite' || command?.kind === 'ref';
  if (!reference && completionStatus(view.state) !== null) closeCompletion(view);
  const spec = formatTransaction(view.state, command);
  if (!spec) return;
  view.dispatch(spec, { userEvent: 'input.format', annotations: isolateHistory.of('full'), scrollIntoView: true });
  const state = view.state;
  if (reference && state.facet(completionSourceFacet) && argumentAt(state, state.selection.main.head)) {
    view.focus();
    startCompletion(view);
  }
}

/** What the toolbar shows as pressed for the selection in `state`. */
export function formatStateOf(state: EditorState): FormatState {
  const ranges = state.selection.ranges;
  return {
    bold: ranges.every((range) => isFormatted(state, range, 'bold')),
    italic: ranges.every((range) => isFormatted(state, range, 'italic')),
    heading: headingLevelAt(state),
    list: listKindAt(state),
  };
}

function sameState(a: FormatState, b: FormatState): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.heading === b.heading && a.list === b.list;
}

/** The key is the editor's even where the command changes nothing (a read-only editor): the browser's own Ctrl-b and Ctrl-i do not run. */
const formatKeymap: readonly KeyBinding[] = [
  {
    key: formatKeys.bold,
    run: (view) => {
      runFormat(view, { kind: 'bold' });
      return true;
    },
    preventDefault: true,
  },
  {
    key: formatKeys.italic,
    run: (view) => {
      runFormat(view, { kind: 'italic' });
      return true;
    },
    preventDefault: true,
  },
];

/**
 * Mod-b and Mod-i (before CodeMirror's default keymap, after a Vim or Emacs mode's own keys),
 * and the report of the format state: `onFormatState()` is read on every check and, when it
 * gives a callback, that callback is called once when the editor starts and then whenever the
 * state at the selection changes (a change of the text, the selection or the syntax tree that
 * leaves it the same calls nothing). It is called during the editor's update, so it must not
 * dispatch to the editor synchronously.
 */
export function formatExtension(onFormatState: () => ((state: FormatState) => void) | undefined): Extension {
  const reporter = ViewPlugin.define((view) => {
    let last: FormatState | null = null;
    const report = (state: EditorState) => {
      const callback = onFormatState();
      if (!callback) return;
      const now = formatStateOf(state);
      if (last && sameState(last, now)) return;
      last = now;
      callback(now);
    };
    report(view.state);
    return {
      update(u) {
        if (u.docChanged || u.selectionSet || syntaxTree(u.state) !== syntaxTree(u.startState)) report(u.state);
      },
    };
  });
  return [Prec.high(keymap.of(formatKeymap)), reporter];
}
