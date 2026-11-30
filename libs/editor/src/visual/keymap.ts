/*
 * Enter, Tab, Shift-Tab, Backspace and Delete in the visual mode.
 *
 * Enter is adapted from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/extensions/visual/visual-keymap.ts, at commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d. Changed: an empty last item of a top-level list
 * leaves it onto a new empty line after `\end` (Overleaf puts the cursor on the existing next
 * line); Enter on a heading line is left to CodeMirror. Tab, Shift-Tab, Backspace and Delete are
 * written here: Overleaf's list indentation goes through its toolbar's list commands. See
 * NOTICE.md.
 *
 * Every command does nothing (returns false) in a read-only editor, with more than one cursor
 * or a non-empty selection, and outside a list's own text, so CodeMirror's keys run as usual.
 * Each edit is one transaction (one undo step) with a user event, so it is the user's edit for
 * track changes. Vim and Emacs come before this keymap: Vim's normal mode keeps its keys.
 */
import { EditorSelection, findClusterBreak, type ChangeSpec, type EditorState } from '@codemirror/state';
import { keymap, type Command, type EditorView } from '@codemirror/view';
import { visualField } from './field';
import { indentOf, itemAt, itemLines, listAt, startsLine, type ListContext } from './lists';

function cursorOf(state: EditorState): number | null {
  if (state.readOnly || state.selection.ranges.length !== 1 || !state.selection.main.empty) return null;
  return state.selection.main.head;
}

function apply(view: EditorView, changes: ChangeSpec[], cursor: (mapped: (pos: number, assoc?: number) => number) => number): void {
  const set = view.state.changes(changes);
  view.dispatch({
    changes: set,
    selection: EditorSelection.cursor(cursor((pos, assoc = -1) => set.mapPos(pos, assoc))),
    scrollIntoView: true,
    userEvent: 'input',
  });
}

/** Enter in a list: a new item at the same indent; on an empty last item, out of the list (or up into the parent list). */
export const listEnter: Command = (view) => {
  const state = view.state;
  const pos = cursorOf(state);
  if (pos === null) return false;
  const ctx = listAt(state, pos);
  const at = ctx ? itemAt(ctx, pos) : null;
  if (!ctx || !at) return false;
  const line = state.doc.lineAt(pos);
  const end = ctx.list.getChild('EndEnv');
  const itemLine = state.doc.lineAt(at.item.from);
  const empty = /^\\item(\[\])?$/.test(line.text.trim()) && itemLine.number === line.number;
  if (empty && end && at.index === ctx.items.length - 1 && state.doc.lineAt(end.from).number === line.number + 1) {
    const endLine = state.doc.lineAt(end.from);
    const parent = listAt(state, ctx.list.from);
    const parentAt = parent ? itemAt(parent, ctx.list.from) : null;
    const removeLine = { from: line.from, to: line.to + 1 };
    if (parent && parentAt) {
      // A nested list: the next item of the list around it.
      const insert = `\n${indentOf(state.doc.lineAt(parentAt.item.from))}${parent.kind === 'description' ? '\\item[] ' : '\\item '}`;
      apply(view, [removeLine, { from: endLine.to, insert }], (map) => map(endLine.to, 1) - (parent.kind === 'description' ? 2 : 0));
    } else {
      apply(view, [removeLine, { from: endLine.to, insert: '\n' }], (map) => map(endLine.to, 1));
    }
    return true;
  }
  const indent = indentOf(itemLine);
  if (ctx.kind === 'description') {
    const insert = `\n${indent}\\item[] `;
    apply(view, [{ from: pos, insert }], () => pos + insert.length - 2);
  } else {
    const insert = `\n${indent}\\item `;
    apply(view, [{ from: pos, insert }], () => pos + insert.length);
  }
  return true;
};

/** The item at the cursor, when the cursor is at its start (right after `\item` and its label). */
function itemStart(state: EditorState, pos: number): { ctx: ListContext; index: number } | null {
  const ctx = listAt(state, pos);
  const at = ctx ? itemAt(ctx, pos) : null;
  if (!ctx || !at || at.item.to !== pos) return null;
  return { ctx, index: at.index };
}

/** Tab at an item's start: the item one level deeper (into a list of the same kind inside the item before). */
export const nestItem: Command = (view) => {
  const state = view.state;
  const pos = cursorOf(state);
  if (pos === null) return false;
  const start = itemStart(state, pos);
  if (!start) return false;
  const { ctx, index } = start;
  const item = ctx.items[index];
  // The first item has no item before it to go under: nothing changes (not a Tab character either).
  if (index === 0 || !item || !startsLine(state, item)) return true;
  const lines = itemLines(state, ctx, index);
  if (!lines) return true;
  // The \begin line first: insertions at one position are applied in the order given, and it
  // must come before the first line's new indent.
  const changes: ChangeSpec[] = [];
  const indent = indentOf(lines.first);
  const before = lines.first.number > 1 ? state.doc.line(lines.first.number - 1) : null;
  const joins = before !== null && before.text.trim() === `\\end{${ctx.kind}}` && endsNestedList(state, before, ctx);
  // Right after a nested list of the same kind: into that list (its \end line moves below the item).
  if (joins && before) changes.push({ from: before.from - 1, to: before.to });
  else changes.push({ from: lines.first.from, insert: `${indent}\\begin{${ctx.kind}}\n` });
  for (let n = lines.first.number; n <= lines.last.number; n++) {
    const l = state.doc.line(n);
    if (l.text.trim() !== '') changes.push({ from: l.from, insert: '  ' });
  }
  changes.push({ from: lines.last.to, insert: joins && before ? `\n${before.text}` : `\n${indent}\\end{${ctx.kind}}` });
  // The cursor stays in the item: in an empty item it is also the end of the item's last line,
  // where the list's \end line is inserted, and it must stay before that line.
  apply(view, changes, (map) => map(pos, -1));
  return true;
};

/** The line `\end{kind}` closes a list that sits directly in this list's text (the item before's nested list). */
function endsNestedList(state: EditorState, line: { from: number; to: number }, ctx: ListContext): boolean {
  const inner = listAt(state, line.from - 1);
  return inner !== null && inner.list.from > ctx.list.from && inner.list.to <= line.to && inner.list.to > line.from && inner.kind === ctx.kind;
}

/** Shift-Tab in a nested list's item: the item one level up, into the list around it. */
export const unnestItem: Command = (view) => {
  const state = view.state;
  const pos = cursorOf(state);
  if (pos === null) return false;
  const ctx = listAt(state, pos);
  const at = ctx ? itemAt(ctx, pos) : null;
  if (!ctx || !at) return false;
  const parent = listAt(state, ctx.list.from);
  const item = ctx.items[at.index];
  const begin = ctx.list.getChild('BeginEnv');
  const end = ctx.list.getChild('EndEnv');
  // Not nested, or a shape this does not rewrite: nothing changes.
  if (!parent || !item || !begin || !end || !startsLine(state, item)) return true;
  const beginLine = state.doc.lineAt(begin.from);
  const endLine = state.doc.lineAt(end.from);
  if (beginLine.text.trim() !== state.sliceDoc(begin.from, begin.to) || endLine.text.trim() !== state.sliceDoc(end.from, end.to)) return true;
  const lines = itemLines(state, ctx, at.index);
  if (!lines) return true;
  const changes: ChangeSpec[] = [];
  for (let n = lines.first.number; n <= lines.last.number; n++) {
    const l = state.doc.line(n);
    const cut = /^( {1,2}|\t)/.exec(l.text)?.[0].length ?? 0;
    if (cut > 0) changes.push({ from: l.from, to: l.from + cut });
  }
  const first = at.index === 0;
  const last = at.index === ctx.items.length - 1;
  if (first) changes.push({ from: beginLine.from, to: beginLine.to + 1 });
  else changes.push({ from: lines.first.from, insert: `${endLine.text}\n` });
  if (last) changes.push({ from: endLine.from - 1, to: endLine.to });
  else changes.push({ from: lines.last.to, insert: `\n${beginLine.text}` });
  apply(view, changes, (map) => map(pos, -1));
  return true;
};

/** The hidden ranges drawn now. */
function replaced(state: EditorState) {
  return state.field(visualField, false)?.replaced ?? null;
}

/**
 * Backspace beside hidden markup deletes what is seen, never what is hidden:
 * - at an item's start (after its drawn marker): the item joins the one before (its line break
 *   and marker go); at the first item, nothing happens;
 * - at the start of a line after a hidden line (an environment's label line, a list's \begin, a
 *   display formula): the cursor goes onto that line, which shows its source; nothing is deleted.
 */
export const visualBackspace: Command = (view) => {
  const state = view.state;
  const pos = cursorOf(state);
  const set = replaced(state);
  if (pos === null || !set || pos === 0) return false;
  const ctx = listAt(state, pos);
  const at = ctx ? itemAt(ctx, pos) : null;
  if (ctx && at && markerDrawn(set, at.item.from)) {
    const item = at.item;
    const option = item.getChild('OptionalArgument');
    // A description's term is followed by a hidden `]`: Backspace after it deletes the term's last character.
    const term = ctx.kind === 'description' && option ? { from: option.from + 1, to: option.to - 1 } : null;
    if (term && option && pos === option.to && term.to > term.from) {
      const text = state.sliceDoc(term.from, term.to);
      const cut = term.from + findClusterBreak(text, text.length, false);
      apply(view, [{ from: cut, to: term.to }], (map) => map(pos));
      return true;
    }
    // The item's start: right after its marker (`\item ` and its label, or a description's `\item[`).
    if (pos === (term ? term.from : item.to)) {
      if (at.index === 0) return true;
      const line = state.doc.lineAt(item.from);
      const from = startsLine(state, item) && line.from > 0 ? line.from - 1 : item.from;
      apply(view, [{ from, to: item.to }], () => from);
      return true;
    }
  }
  if (state.sliceDoc(pos - 1, pos) === '\n' && hiddenEndsAt(set, pos - 1)) {
    view.dispatch({ selection: { anchor: pos - 1 }, scrollIntoView: true, userEvent: 'select' });
    return true;
  }
  return false;
};

/** Delete at the end of a line before a hidden line or a drawn list marker: the same, forwards. */
export const visualDelete: Command = (view) => {
  const state = view.state;
  const pos = cursorOf(state);
  const set = replaced(state);
  if (pos === null || !set || state.sliceDoc(pos, pos + 1) !== '\n') return false;
  const next = pos + 1;
  const ctx = listAt(state, pos);
  const index = ctx ? ctx.items.findIndex((i) => state.doc.lineAt(i.from).from === next && startsLine(state, i)) : -1;
  const item = ctx && index > 0 ? ctx.items[index] : null;
  if (item && markerDrawn(set, item.from)) {
    apply(view, [{ from: pos, to: item.to }], () => pos);
    return true;
  }
  if (hiddenStartsAt(set, next)) {
    view.dispatch({ selection: { anchor: next }, scrollIntoView: true, userEvent: 'select' });
    return true;
  }
  return false;
};

/** A drawn list marker covers the start of the \item at `from` (it is not shown as source). */
function markerDrawn(set: NonNullable<ReturnType<typeof replaced>>, from: number): boolean {
  let found = false;
  set.between(from, from + 1, (f, t) => {
    if (f <= from && t > from) found = true;
  });
  return found;
}

function hiddenEndsAt(set: NonNullable<ReturnType<typeof replaced>>, pos: number): boolean {
  let found = false;
  set.between(pos, pos, (f, t, d) => {
    if (t === pos && f < t && (d.spec as { block?: boolean }).block) found = true;
  });
  return found;
}

function hiddenStartsAt(set: NonNullable<ReturnType<typeof replaced>>, pos: number): boolean {
  let found = false;
  set.between(pos, pos, (f, t, d) => {
    if (f === pos && f < t && (d.spec as { block?: boolean }).block) found = true;
  });
  return found;
}

/** The visual mode's keys, before CodeMirror's own (installed in its compartment, after Vim's and Emacs's). */
export const visualKeymap = keymap.of([
  { key: 'Enter', run: listEnter },
  { key: 'Tab', run: nestItem },
  { key: 'Shift-Tab', run: unnestItem },
  { key: 'Backspace', run: visualBackspace },
  { key: 'Delete', run: visualDelete },
]);
