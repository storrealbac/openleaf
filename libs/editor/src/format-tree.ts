/*
 * Syntax tree helpers for the formatting commands (format.ts).
 *
 * Adapted from Overleaf (https://github.com/overleaf/overleaf), commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d, AGPL-3.0, Copyright (C) Overleaf:
 * services/web/frontend/js/features/source-editor/utils/tree-operations/ancestors.ts
 * (ancestorOfNodeWithType, lastAncestorAtEndPosition, descendantsOfNodeWithType,
 * commonAncestor, matchingAncestor, listDepthForNode). Modified for Openleaf: nodes are
 * compared by their place and type instead of by object identity (`same`), since Lezer may
 * hand out two objects for one node. `wrappable` and `insertable` are written afresh.
 */
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

export function same(a: SyntaxNode | null | undefined, b: SyntaxNode | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.from === b.from && a.to === b.to && a.type === b.type;
}

export function ancestorOfType(node: SyntaxNode | null | undefined, ...types: readonly string[]): SyntaxNode | null {
  for (let ancestor = node; ancestor; ancestor = ancestor.parent) {
    for (const type of types) if (ancestor.type.is(type)) return ancestor;
  }
  return null;
}

export function matchingAncestor(node: SyntaxNode | null | undefined, predicate: (node: SyntaxNode) => boolean): SyntaxNode | null {
  for (let ancestor = node; ancestor; ancestor = ancestor.parent) if (predicate(ancestor)) return ancestor;
  return null;
}

export function lastAncestorAtEndPosition(node: SyntaxNode | null | undefined, to: number): SyntaxNode | null {
  let last: SyntaxNode | null = null;
  for (let ancestor = node; ancestor && ancestor.to === to; ancestor = ancestor.parent) last = ancestor;
  return last;
}

export function commonAncestor(nodeA: SyntaxNode, nodeB: SyntaxNode): SyntaxNode | null {
  let a: SyntaxNode | null = nodeA;
  let b: SyntaxNode | null = nodeB;
  while (a && b) {
    if (same(a, b)) return a;
    if (a.from < b.from) b = b.parent;
    else a = a.parent;
  }
  return null;
}

export function descendantsOfType(node: SyntaxNode, type: string, leaveType?: string): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  node.cursor().iterate((ref) => {
    if (ref.type.is(type)) found.push(ref.node);
    if (leaveType && ref.type.is(leaveType) && !same(ref.node, node)) return false;
    return undefined;
  });
  return found;
}

export function listDepth(node: SyntaxNode | null): number {
  let depth = 0;
  for (let ancestor = node; ancestor; ancestor = ancestor.parent) if (ancestor.type.is('ListEnvironment')) depth++;
  return depth;
}

export function listName(state: EditorState, list: SyntaxNode): string | null {
  const name = list.getChild('BeginEnv')?.getChild('EnvNameGroup')?.getChild('ListEnvName');
  return name ? state.sliceDoc(name.from, name.to).trim() : null;
}

const OPEN = new Set([
  'LaTeX', 'Text', 'Content', 'LongArg', 'ShortArg', 'TabularContent', 'Normal', 'Whitespace', 'NewLine', 'BlankLine',
  'Book', 'Part', 'Chapter', 'Section', 'SubSection', 'SubSubSection', 'Paragraph', 'SubParagraph',
]);

const LITERAL = new Set([
  'RefArgument', 'LabelArgument', 'BibKeyArgument', 'UrlArgument', 'FilePathArgument', 'BareFilePathArgument',
  'PackageArgument', 'EnvNameGroup', 'DocumentClassArgument', 'BibliographyArgument', 'BibliographyStyleArgument',
  'DefinitionArgument', 'InputArgument', 'IncludeArgument', 'SubfileArgument',
]);

const MATH = new Set(['Math', 'DollarMath', 'ParenMath', 'BracketMath', 'EquationEnvironment', 'EquationArrayEnvironment']);

export interface WrapRules {
  blankLines?: boolean;
  forbid?: readonly string[];
  inMath?: boolean;
}

export const STRUCTURE: readonly string[] = ['SectioningCommand', 'Item', 'BeginEnv', 'EndEnv', 'KnownEnvironment', 'Environment'];
export const FORMULAS: readonly string[] = ['DollarMath', 'ParenMath', 'BracketMath', 'EquationEnvironment', 'EquationArrayEnvironment'];

function escapedAt(text: string, pos: number): boolean {
  let n = 0;
  for (let i = pos - 1; i >= 0 && text[i] === '\\'; i--) n++;
  return n % 2 === 1;
}

export function bracesBalance(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '%') {
      const end = text.indexOf('\n', i);
      if (end < 0) return false;
      i = end;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

export function wrappable(state: EditorState, from: number, to: number, rules: WrapRules = {}): boolean {
  if (from > to || from < 0 || to > state.doc.length) return false;
  const text = state.sliceDoc(from, to);
  if (!rules.blankLines && /\n[ \t]*\n/.test(text)) return false;
  if (!bracesBalance(text)) return false;
  const before = state.sliceDoc(Math.max(0, from - 64), from);
  if (escapedAt(before, before.length)) return false;
  if (escapedAt(text, text.length)) return false;
  const forbid = rules.forbid ?? [];
  let ok = true;
  syntaxTree(state).iterate({
    from,
    to,
    enter(ref) {
      if (!ok) return false;
      const n = ref.node;
      if (n.type.isError) {
        ok = false;
        return false;
      }
      const inside = from <= n.from && n.to <= to && (n.from < n.to || (from < n.from && n.to < to));
      const holds = n.from < from && to < n.to;
      const holdsEmpty = from === to && n.from < from && from < n.to;
      const touches = n.to <= from || n.from >= to;
      if (inside) {
        if (forbid.some((type) => n.type.is(type))) ok = false;
        return ok ? undefined : false;
      }
      if (touches && !holdsEmpty) return false;
      if (LITERAL.has(n.name)) ok = false;
      else if (MATH.has(n.name) && (holds || holdsEmpty) && !rules.inMath) ok = false;
      else if (OPEN.has(n.name)) return undefined;
      else if (!n.firstChild) ok = false;
      else if (!holds && !holdsEmpty) ok = false;
      return ok ? undefined : false;
    },
  });
  return ok;
}
