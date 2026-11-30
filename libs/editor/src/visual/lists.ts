/*
 * Lists in the visual mode: where the cursor may stand beside a marker, and the list's
 * structure as the keys (keymap.ts) and later the toolbar read it.
 *
 * The cursor part is adapted from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/extensions/visual/list-item-marker.ts, at
 * commit e039ad26c5bf5422eb57b89fc7e57c75055e631d. Changed: it reads the drawn markers from the
 * visual field (only a drawn marker moves the cursor, and a cursor anywhere inside one, not only
 * at its start); only Left from the item's start goes to the line before (Home stays on the
 * line); a selection that changes the text is left alone. See NOTICE.md.
 */
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type Line, type Transaction } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { visualField } from './field';

export type ListKind = 'itemize' | 'enumerate' | 'description';
const KINDS = new Set<string>(['itemize', 'enumerate', 'description']);

/** The drawn list markers around `pos`: one whose range holds `pos` (its end excluded). */
function markerAt(state: EditorState, pos: number): { from: number; to: number } | null {
  const v = state.field(visualField, false);
  if (!v?.built) return null;
  for (const c of v.built.constructs) {
    if (c.from > pos) break;
    if (!c.marker || c.to <= pos || v.byMarks.has(c.id)) continue;
    return { from: c.from, to: c.to };
  }
  return null;
}

/**
 * A cursor placed before or inside a drawn list marker goes after it: a click or a move
 * forward to the marker's end, a move backward to the end of the line before (when the marker
 * starts its line), so that typing never lands before `\item`.
 */
export const keepCursorOffMarkers = EditorState.transactionFilter.of((tr: Transaction) => {
  if (!tr.selection || tr.docChanged) return tr;
  let selection = tr.selection;
  selection.ranges.forEach((range, index) => {
    if (!range.empty) return;
    const marker = markerAt(tr.startState, range.head);
    if (!marker) return;
    const previous = tr.startState.selection.ranges[index]?.head ?? range.head;
    const line = tr.startState.doc.lineAt(marker.from);
    // Left from the item's start goes on to the line before; anything else (Home, a click, a
    // move from elsewhere) stays after the marker.
    let pos = marker.to;
    if (!tr.isUserEvent('select.pointer') && previous === marker.to && range.head < previous) pos = marker.from === line.from && line.from > 0 ? line.from - 1 : marker.from;
    if (pos !== range.head) selection = selection.replaceRange(EditorSelection.cursor(pos, range.assoc, range.bidiLevel ?? undefined, range.goalColumn), index);
  });
  return selection === tr.selection ? tr : [tr, { selection, scrollIntoView: tr.scrollIntoView }];
});

/** A list the position is in, directly (not inside an argument, a group, a formula or another environment within it). */
export interface ListContext { list: SyntaxNode; kind: ListKind; items: SyntaxNode[] }

function nameOf(state: EditorState, edge: SyntaxNode | null): string | null {
  const group = edge?.getChild('EnvNameGroup');
  const open = group?.firstChild;
  const close = group?.lastChild;
  if (!group || !open || !close || open.name !== 'OpenBrace' || close.name !== 'CloseBrace') return null;
  return state.sliceDoc(open.to, close.from).trim();
}

/** The \item commands directly in the list's text, in order. */
export function itemsOf(list: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  const text = list.getChild('Content')?.getChild('Text');
  for (let child = text?.firstChild; child; child = child.nextSibling) {
    const item = child.name === 'Command' ? child.firstChild?.firstChild : null;
    if (child.firstChild?.name === 'KnownCommand' && item?.name === 'Item') out.push(item);
  }
  return out;
}

/** The list whose text holds `pos` directly, or null. */
export function listAt(state: EditorState, pos: number): ListContext | null {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === 'ListEnvironment') {
      const content = n.getChild('Content');
      const kind = nameOf(state, n.getChild('BeginEnv'));
      if (!content || pos < content.from || pos > content.to || kind === null || !KINDS.has(kind)) return null;
      if (nameOf(state, n.getChild('EndEnv')) !== kind) return null;
      return { list: n, kind: kind as ListKind, items: itemsOf(n) };
    }
    // An item's own label ([term]) is still the list's text.
    if ((n.name.endsWith('Argument') && n.parent?.name !== 'Item') || n.name === 'Group' || n.name === 'NonEmptyGroup' || n.type.is('$MathContainer') || n.type.is('$Environment')) return null;
  }
  return null;
}

/** The item `pos` is in (the last one starting at or before it), and its index. */
export function itemAt(ctx: ListContext, pos: number): { item: SyntaxNode; index: number } | null {
  let found: { item: SyntaxNode; index: number } | null = null;
  ctx.items.forEach((item, index) => {
    if (item.from <= pos) found = { item, index };
  });
  return found;
}

/** The item starts its line (white space before it only). */
export function startsLine(state: EditorState, item: SyntaxNode): boolean {
  const line = state.doc.lineAt(item.from);
  return state.sliceDoc(line.from, item.from).trim() === '';
}

/** The lines of an item: from its first line to the line before the next item or the list's end. */
export function itemLines(state: EditorState, ctx: ListContext, index: number): { first: Line; last: Line } | null {
  const item = ctx.items[index];
  const end = ctx.list.getChild('EndEnv');
  if (!item || !end) return null;
  const next = ctx.items[index + 1];
  const first = state.doc.lineAt(item.from);
  const stop = next ? state.doc.lineAt(next.from) : state.doc.lineAt(end.from);
  if (stop.number <= first.number) return null;
  return { first, last: state.doc.line(stop.number - 1) };
}

/** The leading white space of a line. */
export function indentOf(line: Line): string {
  return /^\s*/.exec(line.text)?.[0] ?? '';
}
