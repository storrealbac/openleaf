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

export type FormatCommand =
  | { kind: 'bold' } | { kind: 'italic' } | { kind: 'underline' } | { kind: 'monospace' }
  | { kind: 'heading'; level: 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' }
  | { kind: 'list'; list: 'itemize' | 'enumerate' } | { kind: 'indent' } | { kind: 'outdent' }
  | { kind: 'math'; display: boolean } | { kind: 'link' } | { kind: 'cite' } | { kind: 'ref' };
export interface FormatState { bold: boolean; italic: boolean; heading: 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' | null; list: 'itemize' | 'enumerate' | null }

export const formatKeys = { bold: 'Mod-b', italic: 'Mod-i' } as const;

export const formatKeyCollisions: Readonly<Record<KeyBindings, readonly string[]>> = {
  default: [],
  vim: ['Mod-b', 'Mod-i'],
  emacs: ['Mod-b'],
};

type RangeResult = { range: SelectionRange; changes?: ChangeSpec };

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

function mathRange(state: EditorState, range: SelectionRange, display: boolean, inline: readonly [string, string]): RangeResult {
  if (!wrappable(state, range.from, range.to, { forbid: [...STRUCTURE, ...FORMULAS] })) return { range };
  let [open, close] = display ? ['\\[', '\\]'] : inline;
  if (display) {
    if (state.sliceDoc(state.doc.lineAt(range.from).from, range.from).trim() !== '') open = `\n${open}`;
    if (state.sliceDoc(range.to, state.doc.lineAt(range.to).to).trim() !== '') close = `${close}\n`;
  }
  return {
    changes: around(range, open, close),
    range: EditorSelection.range(range.anchor + open.length, range.head + open.length),
  };
}

function around(range: SelectionRange, open: string, close: string): ChangeSpec {
  if (range.empty) return { from: range.from, insert: `${open}${close}` };
  return [
    { from: range.from, insert: open },
    { from: range.to, insert: close },
  ];
}

function linkRange(state: EditorState, range: SelectionRange): RangeResult {
  if (!wrappable(state, range.from, range.to, { forbid: STRUCTURE })) return { range };
  return {
    changes: around(range, '\\href{}{', '}'),
    range: EditorSelection.cursor(range.from + '\\href{'.length),
  };
}

function referenceRange(state: EditorState, range: SelectionRange, command: '\\cite' | '\\ref'): RangeResult {
  const pos = range.to;
  if (!wrappable(state, pos, pos, { inMath: true })) return { range };
  return {
    changes: { from: pos, insert: `${command}{}` },
    range: EditorSelection.cursor(pos + command.length + 1),
  };
}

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
