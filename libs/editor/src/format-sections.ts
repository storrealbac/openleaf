/*
 * Heading levels: the sectioning command at the selection, changed, removed or added.
 *
 * Adapted from Overleaf (https://github.com/overleaf/overleaf), commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d, AGPL-3.0, Copyright (C) Overleaf:
 * services/web/frontend/js/features/source-editor/extensions/toolbar/sections.ts
 * (rangeInfo, setSectionHeadingLevel). Modified for Openleaf: nodes compared with `same`;
 * a plain line becomes a heading of its text without its leading and trailing white space,
 * and only when `wrappable` accepts it (no list item, environment, other heading, formula or
 * half of a command inside it; otherwise nothing happens); adding and removing a heading
 * inserts or deletes only the markup (`\section{`, `}`), never the title's text, so track
 * changes records only that; one change per heading when several cursors are in it.
 */
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { ancestorOfType, same, STRUCTURE, wrappable } from './format-tree';

export type HeadingLevel = 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph';
export const HEADING_LEVELS: readonly HeadingLevel[] = ['text', 'section', 'subsection', 'subsubsection', 'paragraph'];

interface RangeInfo {
  command?: SyntaxNode;
  ctrlSeq?: SyntaxNode;
  /** `text`, or the command's name without its backslash (`section`, `chapter`, …). */
  level: string;
}

export function rangeInfo(state: EditorState, range: SelectionRange): RangeInfo {
  const tree = syntaxTree(state);
  const fromAncestor = ancestorOfType(tree.resolveInner(range.from, 1), 'SectioningCommand');
  const toAncestor = ancestorOfType(tree.resolveInner(range.to, -1), 'SectioningCommand');
  const command = fromAncestor ?? toAncestor;
  if (!command) return { level: 'text' };
  if (fromAncestor && toAncestor) {
    if (!same(fromAncestor, toAncestor)) return { level: 'text' };
  } else if (!range.empty) {
    return { level: 'text' };
  }
  const ctrlSeq = command.firstChild;
  if (!ctrlSeq) return { level: 'text' };
  return { command, ctrlSeq, level: state.sliceDoc(ctrlSeq.from + 1, ctrlSeq.to).trim() };
}

/** The heading level at every range, when it is the same for all and one of HEADING_LEVELS; null otherwise. */
export function headingLevelAt(state: EditorState): HeadingLevel | null {
  const levels = new Set(state.selection.ranges.map((range) => rangeInfo(state, range).level));
  if (levels.size !== 1) return null;
  const [level] = [...levels];
  return HEADING_LEVELS.find((l) => l === level) ?? null;
}

type Result = { range: SelectionRange; changes?: ChangeSpec };

/** The changes for one range (changeByRange). `done` holds the headings already changed by another range. */
export function setHeadingLevel(state: EditorState, range: SelectionRange, level: HeadingLevel, done: Set<number>): Result {
  const info = rangeInfo(state, range);
  if (level === info.level) return { range };
  if (info.command && done.has(info.command.from)) return { range };
  if (info.command) done.add(info.command.from);

  // Remove: the heading's text stays.
  if (level === 'text' && info.command) {
    const argument = info.command.getChild('SectioningArgument');
    if (!argument || state.sliceDoc(argument.from, argument.from + 1) !== '{' || state.sliceDoc(argument.to - 1, argument.to) !== '}') return { range };
    // Only the markup goes (`\section*[short]{` and `}`), so track changes records just that.
    const changes = state.changes([
      { from: info.command.from, to: argument.from + 1, insert: '' },
      { from: argument.to - 1, to: info.command.to, insert: '' },
    ]);
    return { range: range.map(changes, 1), changes };
  }

  // Add: the line (or the selection, on lines of its own) becomes a heading.
  if (info.level === 'text') {
    let prefix = `\\${level}{`;
    let suffix = '}';
    const line = state.doc.lineAt(range.anchor);
    let target: { from: number; to: number };
    if (range.empty) {
      const lead = line.text.length - line.text.trimStart().length;
      const trail = line.text.length - line.text.trimEnd().length;
      target = lead + trail >= line.length ? { from: line.to, to: line.to } : { from: line.from + lead, to: line.to - trail };
    } else {
      target = { from: range.from, to: range.to };
      if (range.from !== line.from) prefix = `\n${prefix}`;
      if (range.to !== state.doc.lineAt(range.to).to) suffix += '\n';
    }
    if (done.has(-1 - line.from)) return { range };
    done.add(-1 - line.from);
    if (!wrappable(state, target.from, target.to, { forbid: STRUCTURE })) return { range };
    const changedRange = range.empty
      ? EditorSelection.cursor(
          range.head < target.from ? target.from + prefix.length : range.head > target.to ? range.head + prefix.length + suffix.length : range.head + prefix.length,
        )
      : range.map(state.changes([{ from: target.from, insert: prefix }]), 1);
    const changes: ChangeSpec =
      target.from === target.to
        ? { from: target.from, insert: `${prefix}${suffix}` }
        : [
            { from: target.from, insert: prefix },
            { from: target.to, insert: suffix },
          ];
    return { range: changedRange, changes };
  }

  // Change: only the command's name, so a star and a short title stay.
  if (!info.ctrlSeq) return { range };
  const changes = state.changes([{ from: info.ctrlSeq.from + 1, to: info.ctrlSeq.to, insert: level }]);
  return { range: range.map(changes), changes };
}
