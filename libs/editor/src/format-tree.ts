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

/** The same node of the tree: same place, same type. */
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

/** The descendants of `node` of `type`, not looking inside nodes of `leaveType` (other than `node`). */
export function descendantsOfType(node: SyntaxNode, type: string, leaveType?: string): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  node.cursor().iterate((ref) => {
    if (ref.type.is(type)) found.push(ref.node);
    if (leaveType && ref.type.is(leaveType) && !same(ref.node, node)) return false;
    return undefined;
  });
  return found;
}

/** How many list environments hold `node`. */
export function listDepth(node: SyntaxNode | null): number {
  let depth = 0;
  for (let ancestor = node; ancestor; ancestor = ancestor.parent) if (ancestor.type.is('ListEnvironment')) depth++;
  return depth;
}

/** The name of a list environment (`itemize`, `enumerate`, `description`), or null. */
export function listName(state: EditorState, list: SyntaxNode): string | null {
  const name = list.getChild('BeginEnv')?.getChild('EnvNameGroup')?.getChild('ListEnvName');
  return name ? state.sliceDoc(name.from, name.to).trim() : null;
}

// ---------------------------------------------------------------------------------------
// Whether a range can be wrapped in a command (written afresh for Openleaf).

/**
 * Nodes that carry no delimiter of their own: a brace or a command may be put at their edge
 * or inside them anywhere. Text tokens (Normal, Whitespace) may be split.
 */
const OPEN = new Set([
  'LaTeX', 'Text', 'Content', 'LongArg', 'ShortArg', 'TabularContent', 'Normal', 'Whitespace', 'NewLine', 'BlankLine',
  'Book', 'Part', 'Chapter', 'Section', 'SubSection', 'SubSubSection', 'Paragraph', 'SubParagraph',
]);

/** Arguments that hold a key, a name, a path or code, not text: nothing is put inside them. */
const LITERAL = new Set([
  'RefArgument', 'LabelArgument', 'BibKeyArgument', 'UrlArgument', 'FilePathArgument', 'BareFilePathArgument',
  'PackageArgument', 'EnvNameGroup', 'DocumentClassArgument', 'BibliographyArgument', 'BibliographyStyleArgument',
  'DefinitionArgument', 'InputArgument', 'IncludeArgument', 'SubfileArgument',
]);

/** Containers of formula content. */
const MATH = new Set(['Math', 'DollarMath', 'ParenMath', 'BracketMath', 'EquationEnvironment', 'EquationArrayEnvironment']);

export interface WrapRules {
  /** A blank line (a paragraph break) may be inside the range. */
  blankLines?: boolean;
  /** Node types that must not be inside the range. */
  forbid?: readonly string[];
  /** The range may be inside a formula. */
  inMath?: boolean;
}

/** Text-level structure a text command (bold, a heading, a link, a formula) must not hold. */
export const STRUCTURE: readonly string[] = ['SectioningCommand', 'Item', 'BeginEnv', 'EndEnv', 'KnownEnvironment', 'Environment'];
/** Formula containers, which a formula must not hold. */
export const FORMULAS: readonly string[] = ['DollarMath', 'ParenMath', 'BracketMath', 'EquationEnvironment', 'EquationArrayEnvironment'];

/** Whether the character at `pos` is escaped by an odd run of backslashes before it. */
function escapedAt(text: string, pos: number): boolean {
  let n = 0;
  for (let i = pos - 1; i >= 0 && text[i] === '\\'; i--) n++;
  return n % 2 === 1;
}

/** Whether the braces of `text` (not escaped, not in a comment) balance and never close more than they opened. */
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
      if (end < 0) return false; // a comment would swallow what comes after the range
      i = end;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

/**
 * Whether `from..to` can be put inside a pair of braces (`\textbf{…}`, `\section{…}`, `\(…\)`)
 * without breaking the LaTeX around it or in it:
 * - every node that overlaps the range is either inside it, or holds both of its ends, or is
 *   open text (OPEN); so no command, argument, group, environment or formula is cut in two;
 * - no end falls inside a token that is not plain text (a command's name, an environment's
 *   name, a comment, an escaped character);
 * - neither end is inside a formula (Math), unless `math` allows it;
 * - its braces balance; no blank line, unless allowed; none of `forbid` inside it.
 */
export function wrappable(state: EditorState, from: number, to: number, rules: WrapRules = {}): boolean {
  if (from > to || from < 0 || to > state.doc.length) return false;
  const text = state.sliceDoc(from, to);
  if (!rules.blankLines && /\n[ \t]*\n/.test(text)) return false;
  if (!bracesBalance(text)) return false;
  // An odd run of backslashes right before the range would escape its first character.
  const before = state.sliceDoc(Math.max(0, from - 64), from);
  if (escapedAt(before, before.length)) return false;
  // Nor may the range end in a lone backslash, which would escape the closing brace.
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
      // An empty node counts as inside only away from the range's ends (at an end it only touches).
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
      // A leaf token other than plain text cannot have a brace put in it.
      else if (!n.firstChild) ok = false;
      else if (!holds && !holdsEmpty) ok = false;
      return ok ? undefined : false;
    },
  });
  return ok;
}
