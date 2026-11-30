/*
 * Adapted from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/extensions/visual/atomic-decorations.ts
 * (`createDecorations`) and .../extensions/visual/mark-decorations.ts, at commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d. Changed: the walk produces constructs (what is
 * hidden, what is styled, where the selection reveals it) instead of a finished decoration set,
 * so the field can show and hide one construct without walking the tree again; every shape is
 * checked against the text before anything is hidden, and anything else is left as source;
 * the selection rule is applied by the field (field.ts), not here; the command name of bold and
 * italic is shown with the rest of the source (Overleaf keeps it hidden); footnotes, labels,
 * citations and references are chips with their key or text and a name; lists keep their
 * numbering by kind of list, as LaTeX does; formulas take their decoration after the walk, once
 * every definition is known. See NOTICE.md.
 */
import type { Range } from '@codemirror/state';
import { Decoration, type WidgetType } from '@codemirror/view';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import { figureWalker } from './figures';
import { MathWidget, mathStatus, type MathRenderer } from './math';
import {
  FORMULA_NAME_LENGTH,
  LABELLED_ENVIRONMENTS,
  SHOWN_KEY_LENGTH,
  SHOWN_NOTE_LENGTH,
  SHOWN_URL_LENGTH,
  shownText,
  type LabelledEnvironment,
  type VisualTexts,
} from './texts';
import { tableWalker } from './table/walker';
import { titleWalker } from './title';
import { ChipWidget, EnvironmentLabelWidget, ItemMarkerWidget, LineBreakWidget, TildeWidget } from './widgets';

/** One thing the visual mode draws: what it hides, what it styles, and where the selection shows its source. */
export interface Construct {
  id: number;
  /** Its extent: a selection touching it (either end, inclusive) shows its source. */
  from: number;
  to: number;
  /** Instead of the extent: the lines whose touch shows the source (an environment's begin and end lines). */
  zones?: readonly { from: number; to: number }[];
  /** False for list markers: the selection never shows their source (review marks still do). */
  reveal: boolean;
  /** Replacing decorations, drawn while it is not revealed; atomic. Each carries `spec.c`, the construct's id. */
  hidden: Range<Decoration>[];
  /** Marks drawn whether it is revealed or not (headings, bold, …). */
  styles: Range<Decoration>[];
  /** A list marker: the cursor is kept out of it (lists.ts). */
  marker?: boolean;
  /** Instead of the selection rule, in every editor (read-only too): shown as source now (the folded preamble, title.ts). */
  revealed?: (state: EditorState) => boolean;
}

export interface Formula { tex: string; display: boolean }

export interface Built {
  /** Sorted by `from`. */
  constructs: Construct[];
  /** By id. */
  byId: Construct[];
  /** The definitions passed to the renderer with every formula. */
  macros: string;
  /** The formulas drawn by the renderer, for typesetting ahead of scrolling. */
  formulas: Formula[];
  /** The text has formulas (drawn or not): the renderer is worth asking for. */
  hasFormulas: boolean;
  /** The constructs with their own rule (`revealed`). */
  custom: Construct[];
}

/** What title.ts and figures.ts use to make their constructs, as the rest of this walk does. */
export interface BuildKit {
  state: EditorState;
  tree: Tree;
  texts: VisualTexts;
  construct(from: number, to: number, opts?: { zones?: { from: number; to: number }[] }): Construct;
  hide(c: Construct, from: number, to: number, widget?: WidgetType, block?: boolean): void;
  style(c: Construct, from: number, to: number, cls: string, attributes?: Record<string, string>): void;
  braced(arg: SyntaxNode | null | undefined): { open: SyntaxNode; close: SyntaxNode; from: number; to: number } | null;
  aloneOnLine(node: { from: number; to: number }): boolean;
}

/** Definitions longer than this in all are cut (whole definitions only). */
export const MAX_MACROS_LENGTH = 50_000;

const FORMAT_CLASS: Readonly<Record<string, string>> = {
  TextBoldCommand: 'cm-ol-visual-bold',
  TextItalicCommand: 'cm-ol-visual-italic',
  EmphasisCommand: 'cm-ol-visual-emph',
  UnderlineCommand: 'cm-ol-visual-underline',
  TextTeletypeCommand: 'cm-ol-visual-tt',
  TextSmallCapsCommand: 'cm-ol-visual-sc',
  TextSuperscriptCommand: 'cm-ol-visual-sup',
  TextSubscriptCommand: 'cm-ol-visual-sub',
};

const HEADING_LEVEL: Readonly<Record<string, string>> = {
  PartCtrlSeq: 'part',
  ChapterCtrlSeq: 'chapter',
  SectionCtrlSeq: 'section',
  SubSectionCtrlSeq: 'subsection',
  SubSubSectionCtrlSeq: 'subsubsection',
  ParagraphCtrlSeq: 'paragraph',
  SubParagraphCtrlSeq: 'subparagraph',
};

const BULLETS = ['•', '–', '∗', '·'];
const LIST_KINDS = new Set(['itemize', 'enumerate', 'description']);

function alpha(n: number): string {
  let out = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(97 + ((k - 1) % 26)) + out;
  return out;
}

function roman(n: number): string {
  if (n <= 0 || n >= 4000) return String(n);
  const table: [number, string][] = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ];
  let out = '';
  let k = n;
  for (const [value, letters] of table) {
    while (k >= value) {
      out += letters;
      k -= value;
    }
  }
  return out;
}

/** LaTeX's default labels: itemize by its own depth, enumerate 1. (a) i. A. by its own depth. */
export function listMarker(kind: string, ordinal: number, kindDepth: number): string {
  if (kind === 'itemize') return BULLETS[(kindDepth - 1) % BULLETS.length] ?? '•';
  if (kind === 'enumerate') {
    switch ((kindDepth - 1) % 4) {
      case 0:
        return `${ordinal}.`;
      case 1:
        return `(${alpha(ordinal)})`;
      case 2:
        return `${roman(ordinal)}.`;
      default:
        return `${alpha(ordinal).toUpperCase()}.`;
    }
  }
  return '';
}

interface ListFrame { node: SyntaxNode; kind: string | null; ordinal: number; depth: number; kindDepth: number; items: number }

interface PendingFormula { from: number; to: number; zoneFrom: number; zoneTo: number; block: boolean; tex: string; display: boolean; source: string }

/** The construct ids are their order of creation; `constructs` is sorted afterwards. */
export function buildConstructs(state: EditorState, tree: Tree, renderer: MathRenderer | null, texts: VisualTexts): Built {
  const doc = state.doc;
  const slice = (from: number, to: number) => state.sliceDoc(from, to);
  const byId: Construct[] = [];
  const definitions: string[] = [];
  let definitionsLength = 0;
  const pendingFormulas: PendingFormula[] = [];
  const lists: ListFrame[] = [];

  const construct = (from: number, to: number, opts: { reveal?: boolean; zones?: { from: number; to: number }[]; marker?: boolean } = {}): Construct => {
    const c: Construct = { id: byId.length, from, to, reveal: opts.reveal ?? true, hidden: [], styles: [] };
    if (opts.zones) c.zones = opts.zones;
    if (opts.marker) c.marker = true;
    byId.push(c);
    return c;
  };
  const hide = (c: Construct, from: number, to: number, widget?: WidgetType, block = false) => {
    if (to <= from) return;
    c.hidden.push(Decoration.replace({ widget, block, c: c.id }).range(from, to));
  };
  const style = (c: Construct, from: number, to: number, cls: string, attributes?: Record<string, string>) => {
    if (to <= from) return;
    c.styles.push(Decoration.mark({ class: cls, attributes, inclusive: true }).range(from, to));
  };
  const define = (node: SyntaxNode, text: string = slice(node.from, node.to)) => {
    if (definitionsLength + text.length + 1 > MAX_MACROS_LENGTH) return;
    definitions.push(text);
    definitionsLength += text.length + 1;
  };
  /**
   * `\DeclareMathOperator`, with or without its star, and its two braced arguments, read from
   * the text: the tree ends the command at the star, so the starred form's arguments are not in
   * its node. Null when the two arguments are not both there and balanced.
   */
  const mathOperator = (from: number): string | null => {
    const text = slice(from, Math.min(doc.length, from + 2000));
    const head = /^\\DeclareMathOperator\*?[ \t]*/.exec(text);
    if (!head) return null;
    let i = head[0].length;
    for (let n = 0; n < 2; n++) {
      if (text[i] !== '{') return null;
      let depth = 0;
      let closed = false;
      for (; i < text.length && !closed; i++) {
        const ch = text[i];
        if (ch === '\\') i++;
        else if (ch === '{') depth++;
        else if (ch === '}' && --depth === 0) closed = true;
      }
      if (!closed) return null;
      if (n === 0) while (text[i] === ' ' || text[i] === '\t') i++;
    }
    return text.slice(0, i);
  };
  /** The node alone on its line (white space around it allowed). */
  const aloneOnLine = (node: { from: number; to: number }) => {
    const first = doc.lineAt(node.from);
    const last = doc.lineAt(node.to);
    return slice(first.from, node.from).trim() === '' && slice(node.to, last.to).trim() === '';
  };
  /** The text of an environment's name, when its braces are both there. */
  const envName = (edge: SyntaxNode | null): string | null => {
    const group = edge?.getChild('EnvNameGroup');
    const open = group?.firstChild;
    const close = group?.lastChild;
    if (!group || !open || !close || open.name !== 'OpenBrace' || close.name !== 'CloseBrace' || close.from <= open.to) return null;
    return slice(open.to, close.from).trim();
  };
  /** A braced argument: `{`, content, `}`; null for any other shape. */
  const braced = (arg: SyntaxNode | null | undefined): { open: SyntaxNode; close: SyntaxNode; from: number; to: number } | null => {
    const open = arg?.firstChild;
    const close = arg?.lastChild;
    if (!arg || !open || !close || open === close || open.name !== 'OpenBrace' || close.name !== 'CloseBrace') return null;
    if (open.from !== arg.from || close.to !== arg.to) return null;
    return { open, close, from: open.to, to: close.from };
  };

  const sectioning = (node: SyntaxNode) => {
    const ctrl = node.firstChild;
    if (!ctrl || !ctrl.type.is('$SectioningCtrlSeq')) return;
    const level = HEADING_LEVEL[ctrl.name];
    const arg = braced(node.getChild('SectioningArgument'));
    if (!level || !arg) return;
    if (arg.close.to !== node.to) return;
    if (!/^\\[a-z]+\*?[ \t]*(\[[^[\]{}\n]*\])?[ \t]*\{$/.test(slice(node.from, arg.from))) return;
    if (slice(arg.from, arg.to).trim() === '') return;
    const c = construct(node.from, node.to);
    hide(c, node.from, arg.from);
    hide(c, arg.to, node.to);
    style(c, arg.from, arg.to, `cm-ol-visual-heading cm-ol-visual-${level}`);
  };

  const formatting = (node: SyntaxNode, cls: string) => {
    const ctrl = node.firstChild;
    const argNode = ctrl?.nextSibling;
    if (!ctrl || !argNode || argNode.name !== 'TextArgument' || argNode.from !== ctrl.to || argNode.nextSibling || argNode.to !== node.to) return;
    const arg = braced(argNode);
    if (!arg || arg.to <= arg.from) return;
    const c = construct(node.from, node.to);
    hide(c, node.from, arg.from);
    hide(c, arg.to, node.to);
    style(c, arg.from, arg.to, cls);
  };

  /** A command whose last child is `argName` > ShortTextArgument: its key, when the text before it is `\name*[..][..]{`. */
  const keyed = (node: SyntaxNode, argName: string, prefix: RegExp): { key: string; options: string[] } | null => {
    const last = node.lastChild;
    if (!last || last.name !== argName || last.to !== node.to) return null;
    const arg = braced(last.getChild('ShortTextArgument'));
    if (!arg || arg.close.to !== node.to) return null;
    if (!prefix.test(slice(node.from, arg.from))) return null;
    const key = slice(arg.from, arg.to);
    if (key.trim() === '' || key.includes('\n')) return null;
    const options = node.getChildren('OptionalArgument').map((o) => slice(o.from + 1, o.to - 1));
    return { key, options };
  };

  const cite = (node: SyntaxNode) => {
    const found = keyed(node, 'BibKeyArgument', /^\\[A-Za-z]+\*?([ \t]*\[[^[\]{}\n]*\]){0,2}[ \t]*\{$/);
    if (!found) return;
    const keys = found.key
      .split(',')
      .map((k) => k.trim())
      .filter((k) => k !== '')
      .join(', ');
    const notes = found.options.map((o) => o.replace(/~/g, ' ').trim()).filter((o) => o !== '');
    const shown = shownText(notes.length > 0 ? `${keys}, ${notes.join(', ')}` : keys, SHOWN_KEY_LENGTH);
    const c = construct(node.from, node.to);
    hide(c, node.from, node.to, new ChipWidget('cite', `[${shown}]`, texts.citation(shown)));
  };

  const reference = (node: SyntaxNode) => {
    const found = keyed(node, 'RefArgument', /^\\[A-Za-z]+\*?[ \t]*\{$/);
    if (!found) return;
    const key = shownText(found.key, SHOWN_KEY_LENGTH);
    const eq = slice(node.from, node.from + 6) === '\\eqref';
    const c = construct(node.from, node.to);
    hide(c, node.from, node.to, new ChipWidget('ref', eq ? `(${key})` : `→ ${key}`, texts.reference(key)));
  };

  const label = (node: SyntaxNode) => {
    const found = keyed(node, 'LabelArgument', /^\\label[ \t]*\{$/);
    if (!found) return;
    const key = shownText(found.key, SHOWN_KEY_LENGTH);
    const c = construct(node.from, node.to);
    hide(c, node.from, node.to, new ChipWidget('label', `#${key}`, texts.label(key)));
  };

  const footnote = (node: SyntaxNode) => {
    const argNode = node.lastChild;
    if (!argNode || argNode.name !== 'TextArgument') return;
    const arg = braced(argNode);
    if (!arg || arg.close.to !== node.to || !/^\\footnote[ \t]*\{$/.test(slice(node.from, arg.from))) return;
    const note = shownText(slice(arg.from, arg.to), SHOWN_NOTE_LENGTH);
    if (note === '') return;
    const c = construct(node.from, node.to);
    hide(c, node.from, node.to, new ChipWidget('footnote', note, texts.footnote(note)));
  };

  const href = (node: SyntaxNode) => {
    const urlArg = braced(node.getChild('UrlArgument'));
    const textNode = node.lastChild;
    const text = textNode?.name === 'ShortTextArgument' ? braced(textNode) : null;
    if (!urlArg || !text || text.close.to !== node.to) return;
    if (!/^\\href[ \t]*\{[^{}\n]*\}[ \t]*\{$/.test(slice(node.from, text.from))) return;
    if (slice(text.from, text.to).trim() === '') return;
    const url = shownText(slice(urlArg.from, urlArg.to), SHOWN_URL_LENGTH);
    const c = construct(node.from, node.to);
    hide(c, node.from, text.from);
    hide(c, text.to, node.to);
    // The target is shown as a title only: never a live link.
    style(c, text.from, text.to, 'cm-ol-visual-link', { title: url });
  };

  const url = (node: SyntaxNode) => {
    const arg = braced(node.getChild('UrlArgument'));
    if (!arg || arg.close.to !== node.to || !/^\\url[ \t]*\{$/.test(slice(node.from, arg.from))) return;
    const target = slice(arg.from, arg.to);
    if (target.trim() === '' || target.includes('\n')) return;
    const c = construct(node.from, node.to);
    hide(c, node.from, arg.from);
    hide(c, arg.to, node.to);
    style(c, arg.from, arg.to, 'cm-ol-visual-link cm-ol-visual-url');
  };

  const labelledEnvironment = (node: SyntaxNode, name: LabelledEnvironment) => {
    const begin = node.getChild('BeginEnv');
    const end = node.getChild('EndEnv');
    if (!begin || !end || envName(end) !== envName(begin)) return;
    if (!aloneOnLine(begin) || !aloneOnLine(end)) return;
    const beginLine = doc.lineAt(begin.from);
    const endLine = doc.lineAt(end.from);
    if (beginLine.number >= endLine.number || doc.lineAt(begin.to).number !== beginLine.number || doc.lineAt(end.to).number !== endLine.number) return;
    const zones = [
      { from: beginLine.from, to: beginLine.to },
      { from: endLine.from, to: endLine.to },
    ];
    const c = construct(beginLine.from, endLine.to, { zones });
    hide(c, beginLine.from, beginLine.to, new EnvironmentLabelWidget(texts.begin(name), 'begin', name === 'abstract'), true);
    hide(c, endLine.from, endLine.to, new EnvironmentLabelWidget(texts.end(name), 'end'), true);
  };

  const enterList = (node: SyntaxNode) => {
    const begin = node.getChild('BeginEnv');
    const end = node.getChild('EndEnv');
    const name = envName(begin);
    // Options on \begin (enumitem's labels) change what the markers look like: left as source.
    const plain = begin && end && name !== null && LIST_KINDS.has(name) && envName(end) === name && !begin.getChild('OptionalArgument');
    const kind = plain ? name : null;
    const depth = lists.filter((l) => l.kind !== null).length + (kind ? 1 : 0);
    const kindDepth = lists.filter((l) => l.kind === kind).length + 1;
    lists.push({ node, kind, ordinal: 0, depth, kindDepth, items: 0 });
  };

  const leaveList = () => {
    const frame = lists.pop();
    if (!frame || frame.kind === null || frame.items === 0) return;
    const begin = frame.node.getChild('BeginEnv');
    const end = frame.node.getChild('EndEnv');
    if (!begin || !end) return;
    const beginLine = doc.lineAt(begin.from);
    const endLine = doc.lineAt(end.from);
    if (beginLine.number >= endLine.number) return;
    const zones: { from: number; to: number }[] = [];
    const c = construct(beginLine.from, endLine.to, { zones });
    if (aloneOnLine(begin) && doc.lineAt(begin.to).number === beginLine.number) {
      zones.push({ from: beginLine.from, to: beginLine.to });
      hide(c, beginLine.from, beginLine.to, undefined, true);
    }
    if (aloneOnLine(end) && doc.lineAt(end.to).number === endLine.number) {
      zones.push({ from: endLine.from, to: endLine.to });
      hide(c, endLine.from, endLine.to, undefined, true);
    }
  };

  const item = (node: SyntaxNode) => {
    const frame = lists.at(-1);
    // Only an \item directly in the list's text: Item < KnownCommand < Command < Text < Content < list.
    const owner = node.parent?.parent?.parent?.parent?.parent;
    if (!frame || frame.kind === null || !owner || owner.from !== frame.node.from || owner.to !== frame.node.to || owner.name !== 'ListEnvironment') return;
    const ctrl = node.firstChild;
    if (!ctrl || ctrl.name !== 'ItemCtrlSeq') return;
    for (let child = ctrl.nextSibling; child; child = child.nextSibling) {
      if (child.name !== 'OptionalArgument' && child.name !== 'Whitespace') return;
    }
    const option = node.getChild('OptionalArgument');
    if (option && (option.firstChild?.name !== 'OpenBracket' || option.lastChild?.name !== 'CloseBracket')) return;
    frame.items++;
    frame.ordinal++;
    const line = doc.lineAt(node.from);
    const from = slice(line.from, node.from).trim() === '' ? line.from : node.from;
    if (frame.kind === 'description' && option) {
      // The marker is `\item[`; the term is text, then its `]` is hidden; the space after shows.
      const term = { from: option.from + 1, to: option.to - 1 };
      const c = construct(from, term.from, { reveal: false, marker: true });
      hide(c, from, term.from, new ItemMarkerWidget('', frame.depth));
      hide(c, term.to, option.to);
      style(c, term.from, term.to, 'cm-ol-visual-term');
      return;
    }
    const c = construct(from, node.to, { reveal: false, marker: true });
    const text = option ? shownText(slice(option.from + 1, option.to - 1), 20) : listMarker(frame.kind, frame.ordinal, frame.kindDepth);
    hide(c, from, node.to, new ItemMarkerWidget(text, frame.depth));
  };

  const tilde = (node: SyntaxNode) => {
    if (slice(node.from, node.to) !== '~') return;
    const c = construct(node.from, node.to);
    hide(c, node.from, node.to, new TildeWidget());
  };

  const lineBreak = (node: SyntaxNode) => {
    if (slice(node.from, node.to) !== '\\\\') return;
    const c = construct(node.from, node.to);
    hide(c, node.from, node.to, new LineBreakWidget());
  };

  const formula = (node: SyntaxNode, tex: string, display: boolean) => {
    if (tex.trim() === '') return;
    const block = display && aloneOnLine(node);
    const zoneFrom = block ? doc.lineAt(node.from).from : node.from;
    const zoneTo = block ? doc.lineAt(node.to).to : node.to;
    pendingFormulas.push({ from: node.from, to: node.to, zoneFrom, zoneTo, block, tex, display, source: slice(node.from, node.to) });
  };

  const mathContainer = (node: SyntaxNode) => {
    const text = slice(node.from, node.to);
    if (node.name === 'DollarMath') {
      if (node.getChild('DisplayMath')) {
        if (text.length >= 4 && text.startsWith('$$') && text.endsWith('$$')) formula(node, text.slice(2, -2), true);
      } else if (node.getChild('InlineMath') && text.length >= 2 && text.startsWith('$') && text.endsWith('$') && !text.startsWith('$$')) {
        formula(node, text.slice(1, -1), false);
      }
    } else if (node.name === 'ParenMath') {
      if (text.length >= 4 && text.startsWith('\\(') && text.endsWith('\\)')) formula(node, text.slice(2, -2), false);
    } else if (node.name === 'BracketMath') {
      if (text.length >= 4 && text.startsWith('\\[') && text.endsWith('\\]')) formula(node, text.slice(2, -2), true);
    }
  };

  const mathEnvironment = (node: SyntaxNode) => {
    const begin = node.getChild('BeginEnv');
    const end = node.getChild('EndEnv');
    const content = node.getChild('Content');
    const name = envName(begin);
    if (!begin || !end || !content || name === null || envName(end) !== name || end.to !== node.to) return;
    if (name === 'math') formula(node, slice(content.from, content.to), false);
    else if (name === 'displaymath') formula(node, slice(content.from, content.to), true);
    else formula(node, slice(node.from, node.to), true);
  };

  const kit: BuildKit = { state, tree, texts, construct, hide, style, braced, aloneOnLine };
  const titles = titleWalker(kit);
  const figures = figureWalker(kit);
  const tables = tableWalker(kit);

  tree.iterate({
    enter(ref) {
      const type = ref.type;
      const name = type.name;
      switch (name) {
        case 'Comment':
        case 'VerbatimContent':
        case 'VerbCommand':
        case 'LstInlineCommand':
          return false;
        case 'NewCommand':
        case 'RenewCommand':
        case 'Def':
        case 'NewEnvironment':
          define(ref.node);
          return false;
        case 'UnknownCommand': {
          const ctrl = ref.node.firstChild;
          if (ctrl && /^\\DeclareMathOperator\*?$/.test(slice(ctrl.from, ctrl.to).trim())) {
            const source = mathOperator(ctrl.from);
            if (source !== null) define(ref.node, source);
            return false;
          }
          return undefined;
        }
        case 'SectioningCommand':
          sectioning(ref.node);
          return undefined;
        case 'Cite':
          cite(ref.node);
          return false;
        case 'Ref':
          reference(ref.node);
          return false;
        case 'Label':
          label(ref.node);
          return false;
        case 'FootnoteCommand': {
          const before = byId.length;
          footnote(ref.node);
          // Collapsed into its chip: nothing inside is drawn. Left as source: walked as usual.
          return byId.length > before ? false : undefined;
        }
        case 'HrefCommand':
          href(ref.node);
          return undefined;
        case 'UrlCommand':
          url(ref.node);
          return false;
        case 'Tilde':
          tilde(ref.node);
          return false;
        case 'LineBreak':
          lineBreak(ref.node);
          return false;
        case 'Item':
          item(ref.node);
          return false;
        case 'ListEnvironment':
          enterList(ref.node);
          return undefined;
        case 'DollarMath':
        case 'ParenMath':
        case 'BracketMath':
          mathContainer(ref.node);
          return false;
        case 'EquationEnvironment':
        case 'EquationArrayEnvironment':
          mathEnvironment(ref.node);
          return false;
        case 'Title':
        case 'Author':
        case 'Date':
        case 'Affil':
        case 'Affiliation':
        case 'Maketitle':
          titles.enter(ref.node);
          return undefined;
        case 'IncludeGraphics':
        case 'Caption':
        case 'Centering':
          figures.enter(ref.node);
          return undefined;
        case 'TabularEnvironment':
          // A drawn table is all one grid: nothing inside it is walked (table/walker.ts).
          return tables.enter(ref.node) ? false : undefined;
        default:
          break;
      }
      if (type.is('$ToggleTextFormattingCommand') || type.is('$OtherTextFormattingCommand')) {
        const cls = FORMAT_CLASS[name];
        if (cls) formatting(ref.node, cls);
        return undefined;
      }
      if (type.is('$Environment')) {
        if (tables.enter(ref.node)) return false;
        const n = envName(ref.node.getChild('BeginEnv'));
        const unstarred = n?.replace(/\*$/, '');
        const known = (LABELLED_ENVIRONMENTS as readonly string[]).includes(unstarred ?? '') && (n === unstarred || unstarred === 'figure' || unstarred === 'table');
        if (known) labelledEnvironment(ref.node, unstarred as LabelledEnvironment);
      }
      return undefined;
    },
    leave(ref) {
      if (ref.name === 'ListEnvironment') leaveList();
    },
  });

  const macros = definitions.join('\n');
  const formulas: Formula[] = [];
  for (const f of pendingFormulas) {
    if (!renderer) continue;
    const status = mathStatus(renderer, macros, f.tex, f.display);
    if (status === 'rejected') {
      const c = construct(f.from, f.to);
      style(c, f.from, f.to, 'cm-ol-visual-mathRejected', { title: texts.formulaRejected });
      continue;
    }
    formulas.push({ tex: f.tex, display: f.display });
    const c = construct(f.zoneFrom, f.zoneTo);
    const name = texts.formula(shownText(f.source, FORMULA_NAME_LENGTH));
    hide(c, f.block ? f.zoneFrom : f.from, f.block ? f.zoneTo : f.to, new MathWidget(renderer, f.tex, f.display, macros, f.source, name, f.block), f.block);
  }

  const constructs = byId.filter((c) => c.hidden.length > 0 || c.styles.length > 0).sort((a, b) => a.from - b.from || b.to - a.to);
  return { constructs, byId, macros, formulas, hasFormulas: pendingFormulas.length > 0, custom: constructs.filter((c) => c.revealed) };
}
