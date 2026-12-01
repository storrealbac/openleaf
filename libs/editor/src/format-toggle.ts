/*
 * Bold, italic, underline and monospace: the toggle on each selection range.
 *
 * Adapted from Overleaf (https://github.com/overleaf/overleaf), commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d, AGPL-3.0, Copyright (C) Overleaf:
 * services/web/frontend/js/features/source-editor/commands/ranges.ts (toggleRanges and its
 * helpers getParentNode, getWrappingAncestor, adjustRangeIfNeeded, spansWholeArgument,
 * bubbleUpRange, moveRange) and
 * services/web/frontend/js/features/source-editor/utils/tree-operations/formatting.ts
 * (withinFormattingCommand). Modified for Openleaf:
 * - four commands instead of two, and `\emph` counts as italic (removing italic from
 *   `\emph{…}` keeps the `\emph` name in the parts that stay);
 * - Overleaf's `$ToggleTextFormattingCommand` group, which it adds to the grammar in code, is
 *   the TOGGLEABLE list here; nodes are compared with `same` instead of `===`;
 * - where Overleaf throws (an argument without braces, `\textbf {x}` with a space, a
 *   replacement that does not check out) the range is left as it is;
 * - a selection across blank lines is toggled per paragraph instead of refused: removed from
 *   every paragraph when all of them have it, otherwise added to those that lack it;
 * - a new command is only put around a range that `wrappable` accepts, so no command, group,
 *   formula or comment is cut in two, otherwise the range is left as it is;
 * - the edits insert and delete only the markup (`\textbf{`, `}`) instead of replacing the
 *   whole command, so track changes records just that.
 */
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorSelection, type EditorState, type SelectionRange } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { ancestorOfType, commonAncestor, lastAncestorAtEndPosition, matchingAncestor, same, STRUCTURE, wrappable } from './format-tree';

export type ToggleKind = 'bold' | 'italic' | 'underline' | 'monospace';

export const TOGGLES: Readonly<Record<ToggleKind, { command: string; types: readonly string[] }>> = {
  bold: { command: '\\textbf', types: ['TextBoldCommand'] },
  italic: { command: '\\textit', types: ['TextItalicCommand', 'EmphasisCommand'] },
  underline: { command: '\\underline', types: ['UnderlineCommand'] },
  monospace: { command: '\\texttt', types: ['TextTeletypeCommand'] },
};

const TOGGLEABLE = ['TextBoldCommand', 'TextItalicCommand', 'EmphasisCommand', 'UnderlineCommand', 'TextTeletypeCommand'];

const isKind = (node: SyntaxNode | null | undefined, kind: ToggleKind): node is SyntaxNode =>
  !!node && TOGGLES[kind].types.includes(node.name);
const isToggleable = (node: SyntaxNode | null | undefined): node is SyntaxNode => !!node && TOGGLEABLE.includes(node.name);
const ancestorToggleable = (node: SyntaxNode | null | undefined) => ancestorOfType(node, ...TOGGLEABLE);
const isCtrlSeq = (node: SyntaxNode) => node.name === 'CtrlSeq' || node.name.endsWith('CtrlSeq');

export interface Edit { from: number; to: number; insert: string }
export interface Toggled { edits: Edit[]; range: SelectionRange }

const SKIP_PARENTS = ['LongArg', 'TextArgument', 'OpenBrace', 'CloseBrace'];

function getParentNode(position: number | SyntaxNode, state: EditorState, assoc: -1 | 1 = 1): SyntaxNode | undefined {
  const tree = ensureSyntaxTree(state, 1000) ?? syntaxTree(state);
  let node: SyntaxNode | null | undefined;
  if (typeof position === 'number') {
    node = tree.resolveInner(position, assoc).parent;
    const atEnd = lastAncestorAtEndPosition(node, position);
    if (atEnd?.parent) node = atEnd.parent;
  } else {
    node = position.parent;
  }
  while (node && SKIP_PARENTS.includes(node.name)) node = node.parent;
  return node ?? undefined;
}

function moveRange(range: SelectionRange, from: number, to: number): SelectionRange {
  return range.from === range.anchor ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
}

function argumentOf(command: SyntaxNode): SyntaxNode | null {
  return command.getChild('TextArgument')?.getChild('LongArg') ?? null;
}

function nameOf(state: EditorState, command: SyntaxNode): string {
  const first = command.firstChild;
  return first ? state.sliceDoc(first.from, first.to) : '';
}

function getWrappingAncestor(node: SyntaxNode, kind: ToggleKind): SyntaxNode | null {
  for (let ancestor: SyntaxNode | null = node; ancestor; ancestor = ancestor.parent) {
    if (TOGGLES[kind].types.includes(ancestor.name)) return ancestor;
    if (TOGGLEABLE.includes(ancestor.name)) return null;
  }
  return null;
}

function spansWholeArgument(command: SyntaxNode | null, range: SelectionRange): boolean {
  const argument = command ? argumentOf(command) : null;
  return !!argument && argument.from === range.from && argument.to === range.to;
}

function bubbleUpRange(kind: ToggleKind, node: SyntaxNode | null, range: SelectionRange): SelectionRange {
  let current = range;
  for (let ancestor = ancestorToggleable(node); ancestor && spansWholeArgument(ancestor, current); ancestor = ancestorToggleable(ancestor.parent)) {
    current = moveRange(current, ancestor.from, ancestor.to);
    if (TOGGLES[kind].types.includes(ancestor.name)) {
      const argument = argumentOf(ancestor);
      if (!argument) return range;
      return moveRange(range, argument.from, argument.to);
    }
  }
  return range;
}

function adjustRangeIfNeeded(kind: ToggleKind, range: SelectionRange, state: EditorState): SelectionRange {
  const tree = syntaxTree(state);
  if (tree.length < range.to) return range;
  const nodeLeft = tree.resolveInner(range.from, 1);
  const nodeRight = tree.resolveInner(range.to, -1);
  const parentLeft = getWrappingAncestor(nodeLeft, kind);
  const parentRight = getWrappingAncestor(nodeRight, kind);
  const parent = getParentNode(nodeLeft, state);
  if (isToggleable(parent) && spansWholeArgument(parent, range)) return bubbleUpRange(kind, ancestorToggleable(nodeLeft), range);
  if (!parentLeft) return bubbleUpRange(kind, ancestorToggleable(nodeLeft), range);
  if (isCtrlSeq(nodeLeft) && range.empty) {
    const command = nodeLeft.parent?.parent?.parent;
    return command ? EditorSelection.cursor(command.from) : range;
  }
  let { from, to } = range;
  if (isCtrlSeq(nodeLeft)) from = nodeLeft.to + 1;
  if (nodeLeft.name === 'OpenBrace') from = nodeLeft.to;
  if (same(parentLeft, parentRight) && nodeRight.name === 'CloseBrace') to = nodeRight.from;
  return bubbleUpRange(kind, parentLeft, moveRange(range, from, to));
}

export function formattedAt(state: EditorState, range: { from: number; to: number }, kind: ToggleKind): boolean {
  const tree = syntaxTree(state);
  const nodeLeft = tree.resolveInner(range.from, -1);
  const left = matchingAncestor(nodeLeft, (node) => isKind(node, kind));
  if (!left) return false;
  const nodeRight = tree.resolveInner(range.to, 1);
  const ancestor = commonAncestor(left, nodeRight);
  return !!ancestor && !!matchingAncestor(ancestor, (node) => isKind(node, kind));
}

export function isFormatted(state: EditorState, range: SelectionRange, kind: ToggleKind): boolean {
  return formattedAt(state, adjustRangeIfNeeded(kind, range, state), kind);
}

function wrap(state: EditorState, range: SelectionRange, command: string): Toggled {
  if (!wrappable(state, range.from, range.to, { forbid: STRUCTURE })) return { edits: [], range };
  const open = `${command}{`;
  return {
    edits: range.empty ? [insertAt(range.from, `${open}}`)] : [insertAt(range.from, open), insertAt(range.to, '}')],
    range: moveRange(range, range.from + open.length, range.to + open.length),
  };
}

function shapeOf(state: EditorState, command: SyntaxNode | null | undefined): { name: string; argument: SyntaxNode } | null {
  if (!command) return null;
  const argument = argumentOf(command);
  if (!argument) return null;
  const name = nameOf(state, command);
  if (state.sliceDoc(command.from, argument.from) !== `${name}{` || state.sliceDoc(argument.to, command.to) !== '}') return null;
  return { name, argument };
}

function insertAt(pos: number, insert: string): Edit {
  return { from: pos, to: pos, insert };
}
function deletion(from: number, to: number): Edit {
  return { from, to, insert: '' };
}

function toggleOne(state: EditorState, initial: SelectionRange, kind: ToggleKind): Toggled {
  const command = TOGGLES[kind].command;
  const unchanged: Toggled = { edits: [], range: initial };
  const range = adjustRangeIfNeeded(kind, initial, state);
  const content = state.sliceDoc(range.from, range.to);
  const atStart = getParentNode(range.from, state, range.from === 0 ? 1 : -1);
  const atEnd = range.empty ? atStart : getParentNode(range.to, state, range.to === state.doc.length ? -1 : 1);
  const tree = ensureSyntaxTree(state, 1000) ?? syntaxTree(state);
  const singleNode = same(tree.resolveInner(range.from, 1), tree.resolveInner(range.to, -1));

  if (!singleNode && !same(atStart, atEnd)) {
    const startIsKind = isKind(atStart, kind);
    const endIsKind = isKind(atEnd, kind);
    const startParent = atStart?.parent?.parent?.parent;
    const endParent = atEnd?.parent?.parent?.parent;
    if (startIsKind && endIsKind && startParent && endParent && same(startParent, endParent)) {
      const first = shapeOf(state, atStart);
      const second = shapeOf(state, atEnd);
      if (!first || !second || !wrappable(state, atStart.from, atEnd.to, { forbid: STRUCTURE })) return unchanged;
      return {
        edits: [deletion(first.argument.to, atStart.to), deletion(atEnd.from, second.argument.from)],
        range: moveRange(range, range.from, range.to - second.name.length - 1 - 1),
      };
    }
    if (endIsKind && same(atEnd.parent?.parent?.parent, atStart)) {
      const shape = shapeOf(state, atEnd);
      if (!shape || !wrappable(state, range.from, atEnd.to, { forbid: STRUCTURE })) return unchanged;
      return {
        edits: [insertAt(range.from, `${shape.name}{`), deletion(atEnd.from, shape.argument.from)],
        range: moveRange(range, range.from + shape.name.length + 1, range.to),
      };
    }
    if (startIsKind && same(atStart.parent?.parent?.parent, atEnd)) {
      const shape = shapeOf(state, atStart);
      if (!shape || !wrappable(state, atStart.from, range.to, { forbid: STRUCTURE })) return unchanged;
      return {
        edits: [deletion(shape.argument.to, atStart.to), insertAt(range.to, '}')],
        range: moveRange(range, range.from, range.to - 1),
      };
    }
    return unchanged;
  }

  const ancestor = atStart;
  if (/\n[ \t]*\n/.test(content)) return unchanged;
  const cursorBeforeAncestor = range.empty && !!ancestor && range.from === ancestor.from && isKind(ancestor, kind);
  if (cursorBeforeAncestor || !isKind(ancestor, kind)) return wrap(state, range, command);

  const shape = shapeOf(state, ancestor);
  if (!shape) return unchanged;
  const { name, argument } = shape;

  if (range.from === argument.from && range.to !== argument.to) {
    return {
      edits: range.empty ? [] : [deletion(ancestor.from, argument.from), insertAt(range.to, `${name}{`)],
      range: moveRange(range, range.from - name.length - 1, range.to - name.length - 1),
    };
  }
  if (range.to === argument.to && range.from !== argument.from) {
    return {
      edits: range.empty ? [] : [insertAt(range.from, '}'), deletion(argument.to, ancestor.to)],
      range: moveRange(range, range.from + 1, range.to + 1),
    };
  }
  if (range.from !== argument.from && range.to !== argument.to) {
    if (!wrappable(state, range.from, range.to)) return unchanged;
    return {
      edits: range.empty ? [insertAt(range.from, `}${name}{`)] : [insertAt(range.from, '}'), insertAt(range.to, `${name}{`)],
      range: moveRange(range, range.from + 1, range.to + 1),
    };
  }
  if (spansWholeArgument(ancestor, range)) {
    return {
      edits: [deletion(ancestor.from, argument.from), deletion(argument.to, ancestor.to)],
      range: moveRange(range, range.from - name.length - 1, range.to - name.length - 1),
    };
  }
  return wrap(state, range, command);
}

function paragraphs(state: EditorState, from: number, to: number): { from: number; to: number }[] {
  const text = state.sliceDoc(from, to);
  const parts: { from: number; to: number }[] = [];
  const blank = /\n[ \t]*\n(?:[ \t]*\n)*/g;
  let start = 0;
  const push = (a: number, b: number) => {
    const piece = text.slice(a, b);
    const lead = piece.length - piece.trimStart().length;
    const trail = piece.length - piece.trimEnd().length;
    if (a + lead < b - trail) parts.push({ from: from + a + lead, to: from + b - trail });
  };
  for (let m = blank.exec(text); m; m = blank.exec(text)) {
    push(start, m.index);
    start = m.index + m[0].length;
  }
  push(start, text.length);
  return parts;
}

export function toggleRange(state: EditorState, range: SelectionRange, kind: ToggleKind): Toggled {
  if (!/\n[ \t]*\n/.test(state.sliceDoc(range.from, range.to))) return toggleOne(state, range, kind);
  const parts = paragraphs(state, range.from, range.to);
  if (parts.length === 0) return { edits: [], range };
  const pieces = parts.map((p) => EditorSelection.range(p.from, p.to));
  const formatted = pieces.map((piece) => isFormatted(state, piece, kind));
  const allFormatted = formatted.every(Boolean);
  const results = pieces.map((piece, i) => (!allFormatted && formatted[i] ? { edits: [], range: piece } : toggleOne(state, piece, kind)));
  const edits = results.flatMap((r) => r.edits).sort((a, b) => a.from - b.from);
  for (let i = 1; i < edits.length; i++) {
    const previous = edits[i - 1];
    const edit = edits[i];
    if (previous && edit && edit.from < previous.to) return { edits: [], range };
  }
  let shift = 0;
  let first: number | null = null;
  let last = range.to;
  for (const result of results) {
    if (first === null) first = result.range.from + shift;
    last = result.range.to + shift;
    for (const edit of result.edits) shift += edit.insert.length - (edit.to - edit.from);
  }
  return { edits, range: moveRange(range, first ?? range.from, last) };
}
