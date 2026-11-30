/*
 * Lists: wrapping lines in `itemize` or `enumerate`, unwrapping, switching the kind, and
 * nesting (indent) and un-nesting (outdent) items.
 *
 * Adapted from Overleaf (https://github.com/overleaf/overleaf), commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d, AGPL-3.0, Copyright (C) Overleaf:
 * services/web/frontend/js/features/source-editor/extensions/toolbar/lists.ts
 * (ancestorListType, wrapRangeInList, unwrapRangeFromList, toggleListForRange) and
 * services/web/frontend/js/features/source-editor/extensions/toolbar/commands.ts
 * (indentIncrease, indentDecrease). Modified for Openleaf:
 * - node names are looked up by name (the grammar's terms are not exported here);
 * - lines are wrapped only when `wrappable` accepts them (no heading among them, no half of
 *   a command, group or environment, not in a formula); otherwise nothing happens;
 * - wrapping inserts only the new markup (the \begin and \end lines, each line's new
 *   indentation and `\item `): the lines' text is not deleted and inserted again, so track
 *   changes records only the markup; trailing white space stays; the selection stays on the
 *   same text (Overleaf moves the cursor to the end of the last item);
 * - blank lines among several selected lines do not become empty items;
 * - indent does nothing on a list's first item (a nested list before any `\item` is a LaTeX
 *   error);
 * - one change per list when several cursors are in it.
 */
import { getIndentUnit, IndentContext, indentString, syntaxTree } from '@codemirror/language';
import { ChangeSet, type ChangeSpec, type EditorState, type SelectionRange } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { ancestorOfType, descendantsOfType, listDepth, listName, wrappable } from './format-tree';

export type ListKind = 'itemize' | 'enumerate';

type Result = { range: SelectionRange; changes?: ChangeSpec };

/** The innermost list at the main selection's head (Overleaf looks at the first range's anchor), or null. */
function innermostList(state: EditorState, pos: number, side: -1 | 0 | 1 = 0): SyntaxNode | null {
  return ancestorOfType(syntaxTree(state).resolveInner(pos, side), 'ListEnvironment');
}

/** The kind of the innermost list holding the main cursor: itemize or enumerate, null in another kind or none. */
export function listKindAt(state: EditorState): ListKind | null {
  const list = innermostList(state, state.selection.main.head);
  const name = list ? listName(state, list) : null;
  return name === 'itemize' || name === 'enumerate' ? name : null;
}

/** What may not be inside lines that become items. */
const NOT_IN_ITEMS = ['SectioningCommand'];

function wrapRangeInList(state: EditorState, range: SelectionRange, environment: string, prefix: string): Result {
  const fromLine = state.doc.lineAt(range.from);
  const toLine = state.doc.lineAt(range.to);
  // Whole lines, with the line break after the last (a comment at its end holds that break).
  if (!wrappable(state, fromLine.from, Math.min(toLine.to + 1, state.doc.length), { blankLines: true, forbid: NOT_IN_ITEMS })) return { range };
  const cx = new IndentContext(state);
  const columns = cx.lineIndent(range.from);
  const unit = getIndentUnit(state);
  const indent = indentString(state, columns);
  const itemIndent = indentString(state, columns + unit);
  // Only what is new is inserted (the \begin line, each line's indentation and \item, the \end
  // line), so track changes records just that; each line's text stays where it is.
  const begin = `${indent}\\begin{${environment}}\n`;
  const several = fromLine.number !== toLine.number;
  const edits: { from: number; to: number; insert: string }[] = [];
  for (let n = fromLine.number; n <= toLine.number; n++) {
    const line = state.doc.line(n);
    if (several && line.text.trim() === '') continue;
    const lead = line.text.length - line.text.trimStart().length;
    edits.push({ from: line.from, to: line.from + lead, insert: `${itemIndent}${prefix}` });
  }
  const first = edits[0];
  if (first && first.from === fromLine.from) first.insert = begin + first.insert;
  else edits.unshift({ from: fromLine.from, to: fromLine.from, insert: begin });
  // The selection moves with the text, a cursor in the indentation to after the new \item;
  // then the \end line goes after the last line, after the selection.
  const lines = state.changes(edits);
  const end = lines.mapPos(toLine.to, 1);
  const close = ChangeSet.of([{ from: end, insert: `\n${indent}\\end{${environment}}` }], lines.newLength);
  return { range: range.map(lines, 1).map(close, -1), changes: lines.compose(close) };
}

function unwrapRangeFromList(state: EditorState, range: SelectionRange, environment: string): Result {
  const list = innermostList(state, range.from);
  if (!list) return { range };
  const fromLine = state.doc.lineAt(range.from);
  const toLine = state.doc.lineAt(range.to);
  const listFromLine = state.doc.lineAt(list.from);
  const listToLine = state.doc.lineAt(list.to);
  // The selected lines must be inside the list, between its \begin and \end lines.
  if (fromLine.number <= listFromLine.number || toLine.number >= listToLine.number) return { range };
  const cx = new IndentContext(state);
  const columns = cx.lineIndent(range.from);
  const unit = getIndentUnit(state);
  const indent = indentString(state, Math.max(0, columns - unit));
  const changes: ChangeSpec[] = [];
  if (listFromLine.number === fromLine.number - 1) {
    // No items before these: the \begin goes.
    changes.push({ from: listFromLine.from, to: listFromLine.to + 1, insert: '' });
  } else {
    // The items before stay in a list of their own.
    changes.push({ from: fromLine.from, insert: `${indent}\\end{${environment}}\n` });
  }
  for (let n = fromLine.number; n <= toLine.number; n++) {
    const line = state.doc.line(n);
    const to = line.from + unit;
    if (to <= line.to && /^\s*$/.test(state.doc.sliceString(line.from, to))) changes.push({ from: line.from, to, insert: '' });
  }
  if (listToLine.number === toLine.number + 1) {
    // No items after these: the \end goes.
    changes.push({ from: listToLine.from, to: Math.min(listToLine.to + 1, state.doc.length), insert: '' });
  } else {
    // The items after start a list of their own.
    changes.push({ from: toLine.to, insert: `\n${indent}\\begin{${environment}}` });
  }
  return { range: range.map(state.changes(changes), -1), changes };
}

/**
 * The list button: the selected lines become items of a new list; in a list of this kind,
 * the list is unwrapped (its \begin and \end lines and its own \item commands go; nested lists
 * stay); in a list of the other kind (or a description), the kind is switched.
 */
export function toggleList(state: EditorState, range: SelectionRange, environment: ListKind, done: Set<number>): Result {
  let list = innermostList(state, range.head);
  if (!list && !range.empty) {
    // A selection of exactly a whole list.
    const at = innermostList(state, range.from, 1);
    if (at && at.from === range.from && at.to === range.to) list = at;
  }
  if (!list) return wrapRangeInList(state, range, environment, '\\item ');
  if (done.has(list.from)) return { range };
  done.add(list.from);
  const begin = list.getChild('BeginEnv');
  const end = list.getChild('EndEnv');
  const beginName = begin?.getChild('EnvNameGroup')?.getChild('ListEnvName');
  const endName = end?.getChild('EnvNameGroup')?.getChild('ListEnvName');
  if (!begin || !end || !beginName || !endName) return { range };
  const name = state.sliceDoc(beginName.from, beginName.to).trim();
  if (name !== environment) {
    const changes = state.changes([
      { from: beginName.from, to: beginName.to, insert: environment },
      { from: endName.from, to: endName.to, insert: environment },
    ]);
    return { range: range.map(changes), changes };
  }
  const beginLine = state.doc.lineAt(begin.from);
  const endLine = state.doc.lineAt(end.from);
  // Whether the command is alone on its line, apart from white space.
  const emptyBeginLine = /^\s*\\begin\{[^}]*}\s*$/.test(beginLine.text);
  const emptyEndLine = /^\s*\\end\{[^}]*}\s*$/.test(endLine.text);
  const spec: ChangeSpec[] = [
    {
      from: emptyBeginLine ? beginLine.from : begin.from,
      to: emptyBeginLine ? Math.min(beginLine.to + 1, state.doc.length) : begin.to,
      insert: '',
    },
    {
      from: emptyEndLine ? Math.max(endLine.from - 1, 0) : end.from,
      to: emptyEndLine ? endLine.to : end.to,
      insert: '',
    },
  ];
  const unit = getIndentUnit(state);
  const cx = new IndentContext(state);
  for (const item of descendantsOfType(list, 'Item', 'ListEnvironment')) {
    let from = item.from;
    const line = state.doc.lineAt(item.from);
    // An item alone at the start of its line loses one unit of indentation.
    if (state.sliceDoc(line.from, item.from).trim().length === 0) from -= Math.min(cx.lineIndent(item.from), unit, item.from - line.from);
    spec.push({ from, to: item.to, insert: '' });
  }
  const changes = state.changes(spec);
  return { range: range.map(changes), changes };
}

/** Indent: the selected items go into a list of their own, nested in the list they are in, of its kind. Nothing outside a list or on its first item. */
export function indentItems(state: EditorState, range: SelectionRange, done: Set<number>): Result {
  const list = innermostList(state, range.anchor);
  if (!list || listDepth(syntaxTree(state).resolveInner(range.anchor)) < 1) return { range };
  const name = listName(state, list);
  if (!name) return { range };
  const firstItem = descendantsOfType(list, 'Item', 'ListEnvironment')[0];
  const fromLine = state.doc.lineAt(range.from);
  if (!firstItem || (firstItem.from >= fromLine.from && firstItem.from <= fromLine.to)) return { range };
  if (state.doc.lineAt(list.from).number >= fromLine.number || state.doc.lineAt(list.to).number <= state.doc.lineAt(range.to).number) return { range };
  if (done.has(fromLine.from)) return { range };
  done.add(fromLine.from);
  return wrapRangeInList(state, range, name, '');
}

/** Outdent: the selected items leave the nested list they are in, for the list around it. Nothing at the outermost level. */
export function outdentItems(state: EditorState, range: SelectionRange, done: Set<number>): Result {
  if (listDepth(syntaxTree(state).resolveInner(range.anchor)) < 2) return { range };
  const list = innermostList(state, range.from);
  const name = list ? listName(state, list) : null;
  if (!list || !name) return { range };
  if (done.has(list.from)) return { range };
  done.add(list.from);
  return unwrapRangeFromList(state, range, name);
}
