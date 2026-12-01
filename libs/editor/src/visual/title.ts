/*
 * The preamble folded into one line, `\begin{document}`'s neighbour; and the title block drawn
 * where `\maketitle` stands.
 *
 * Adapted in part from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/extensions/visual/atomic-decorations.ts
 * (the preamble's extent and its fold, the `\title` and `\author` collection, the MakeTitle
 * decoration), .../visual-widgets/preamble.ts (PreambleWidget) and
 * .../visual-widgets/maketitle.ts (MakeTitleWidget: the title and the authors split at `\and`,
 * a click selecting the argument), at commit e039ad26c5bf5422eb57b89fc7e57c75055e631d.
 * Changed: the preamble ends at the line before `\begin{document}` (Overleaf ends it at
 * `\maketitle` or the last `\title`/`\author`), starts at `\documentclass`'s line, and is not
 * folded without both; it is one construct of the visual field with its own rule (the cursor
 * placed in it by the user, an explicit open, or a mark in it); the cursor is not moved out of
 * it when a document opens (a cursor left at its start by no user action does not open it
 * instead); the title block's text is plain text converted from the arguments (Overleaf
 * typesets them with MathJax), the date is shown, `\thanks` is left out with a mark, and an
 * argument with a command it does not know is shown as its source; the block is left as source
 * whenever LaTeX's result is not certain. See NOTICE.md.
 *
 * The rules:
 * - The preamble: from the line of the first `\documentclass` (at the top level, first on its
 *   line) to the line before the first `\begin{document}` (first on its line), both needed. It
 *   is folded into one quiet line, "Preamble: N lines", a button. It opens on a click or Enter
 *   on that line, and whenever the cursor (placed by the user), a review mark, a comment, a
 *   diagnostic or the revealed line is inside it; it folds again when the cursor leaves. A
 *   collaborator's cursor does not open it. A read-only editor opens it on a click only.
 * - The title block: at the first `\maketitle`, alone on its line and after the preamble, when
 *   a `\title{…}` came before it. Left as source: `\title` or `\author` with an option, more
 *   than one `\author` (authblk would join them, the standard classes keep the last), `\affil`,
 *   a second `\maketitle` (LaTeX prints nothing for it), `\maketitle` before any `\title`.
 *   The title, the authors and the date are plain text: `\and` separates authors, `\\` lines,
 *   `\today` is the words "today's date", `\thanks{…}` is a mark; no `\date` is today's date as
 *   in LaTeX. An argument holding anything else (an unknown command, math) is shown as its
 *   source, as text. Clicking the title, the authors or the date puts the cursor at the start of
 *   that argument, which opens the preamble.
 */
import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, Transaction, type EditorSelection, type EditorState } from '@codemirror/state';
import { EditorView, WidgetType } from '@codemirror/view';
import type { SyntaxNode, Tree } from '@lezer/common';
import { editorPalettes } from '../theme';
import type { BuildKit } from './build';
import { shownText } from './texts';

const SHOWN_LINE_LENGTH = 300;

export interface Fold {
  from: number;
  to: number;
  lines: number;
}

export function preambleFold(state: EditorState, tree: Tree): Fold | null {
  const doc = state.doc;
  const startsLine = (pos: number) => state.sliceDoc(doc.lineAt(pos).from, pos).trim() === '';
  let classFrom = -1;
  const top = tree.topNode.cursor();
  if (!top.firstChild()) return null;
  do {
    if (top.name !== 'Text') continue;
    const n = top.node.cursor();
    if (!n.firstChild()) continue;
    do {
      if (n.name === 'Command' && classFrom < 0) {
        const known = n.node.firstChild;
        const command = known?.firstChild;
        if (known?.name === 'KnownCommand' && command?.name === 'DocumentClass') {
          if (!startsLine(command.from)) return null;
          classFrom = command.from;
        }
      } else if (n.name === 'KnownEnvironment' && n.node.firstChild?.name === 'DocumentEnvironment') {
        if (classFrom < 0) return null;
        const begin = n.node.firstChild?.getChild('BeginEnv');
        if (!begin?.getChild('EnvNameGroup')?.getChild('CloseBrace') || !startsLine(begin.from)) return null;
        const classLine = doc.lineAt(classFrom);
        const beginLine = doc.lineAt(begin.from);
        if (beginLine.number <= classLine.number) return null;
        return { from: classLine.from, to: beginLine.from - 1, lines: beginLine.number - classLine.number };
      }
    } while (n.nextSibling());
  } while (top.nextSibling());
  return null;
}

export const openPreamble = StateEffect.define<{ from: number; to: number } | null>();

interface FoldState {
  open: { from: number; to: number } | null;
  userPlaced: boolean;
}

function touches(selection: EditorSelection, zone: { from: number; to: number }): boolean {
  return selection.ranges.some((r) => (zone.from <= r.from && zone.to >= r.from) || (zone.from <= r.to && zone.to >= r.to));
}

export const preambleState = StateField.define<FoldState>({
  create: () => ({ open: null, userPlaced: false }),
  update(value, tr) {
    let open = value.open && tr.docChanged ? { from: tr.changes.mapPos(value.open.from, 1), to: tr.changes.mapPos(value.open.to, -1) } : value.open;
    let opened = false;
    for (const e of tr.effects) {
      if (e.is(openPreamble)) {
        open = e.value;
        opened = true;
      }
    }
    let userPlaced = value.userPlaced;
    if (tr.selection) {
      userPlaced = tr.annotation(Transaction.userEvent) !== undefined;
      if (open && !opened && !touches(tr.selection, open)) open = null;
    }
    if (open === value.open && userPlaced === value.userPlaced) return value;
    return { open, userPlaced };
  },
});

function preambleRevealed(state: EditorState, from: number, to: number): boolean {
  const f = state.field(preambleState, false);
  if (f?.open && f.open.from <= to && f.open.to >= from) return true;
  if (state.readOnly) return false;
  const selection = state.selection;
  if (!touches(selection, { from, to })) return false;
  const main = selection.main;
  if (!f?.userPlaced && selection.ranges.length === 1 && main.empty && main.head === from) return false;
  return true;
}

function openFold(view: EditorView): void {
  const fold = preambleFold(view.state, syntaxTree(view.state));
  if (!fold) return;
  const readOnly = view.state.readOnly;
  view.dispatch({
    effects: openPreamble.of({ from: fold.from, to: fold.to }),
    selection: readOnly ? view.state.selection : { anchor: fold.from },
    userEvent: 'select',
    scrollIntoView: !readOnly,
  });
  view.focus();
}

export class PreambleWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly hint: string,
  ) {
    super();
  }

  override eq(other: PreambleWidget): boolean {
    return other.text === this.text && other.hint === this.hint;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'cm-ol-visual-preamble';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-ol-visual-preambleButton';
    button.setAttribute('aria-expanded', 'false');
    button.title = this.hint;
    const icon = document.createElement('span');
    icon.className = 'cm-ol-visual-preambleIcon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '▸';
    const text = document.createElement('span');
    text.textContent = this.text;
    button.append(icon, text);
    dom.append(button);
    dom.addEventListener('mousedown', (event) => event.preventDefault());
    dom.addEventListener('click', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      openFold(view);
    });
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openFold(view);
    });
    return dom;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

type Piece = { kind: 'text'; text: string } | { kind: 'today' } | { kind: 'thanks' } | { kind: 'break' } | { kind: 'and' };
export type Run = { kind: 'text'; text: string } | { kind: 'today' } | { kind: 'thanks' };
export type Part = { lines: Run[][] } | { source: string };
export interface TitleModel {
  title: Part;
  authors: Part[] | { source: string };
  date: Part | null;
  clickable: { title: boolean; author: boolean; date: boolean };
}

const PLAIN_STYLES = new Set(['TextBoldCommand', 'TextItalicCommand', 'EmphasisCommand', 'UnderlineCommand', 'TextTeletypeCommand', 'TextSmallCapsCommand']);
const ESCAPED: Readonly<Record<string, string>> = { '\\&': '&', '\\%': '%', '\\$': '$', '\\#': '#', '\\_': '_', '\\{': '{', '\\}': '}', '\\ ': ' ', '\\,': '\u2009' };

interface Arg { from: number; to: number; inner: SyntaxNode | null }

type Braced = BuildKit['braced'];

function plainArg(state: EditorState, braced: Braced, node: SyntaxNode, argName: string, prefix: RegExp): Arg | null {
  const argNode = node.getChild(argName);
  const arg = braced(argNode);
  if (!argNode || !arg || arg.close.to !== node.to) return null;
  if (!prefix.test(state.sliceDoc(node.from, arg.from))) return null;
  return { from: arg.from, to: arg.to, inner: argNode.getChild('LongArg') ?? argNode.getChild('ShortArg') };
}

class TitleCollector {
  title: Arg | null = null;
  authors: Arg[] = [];
  date: Arg | null = null;
  hasDate = false;
  uncertain = false;

  constructor(
    readonly state: EditorState,
    readonly braced: Braced,
  ) {}

  add(node: SyntaxNode): void {
    switch (node.name) {
      case 'Title': {
        const arg = plainArg(this.state, this.braced, node, 'TextArgument', /^\\title[ \t]*\{$/);
        if (!arg) this.uncertain = true;
        else this.title = arg;
        break;
      }
      case 'Author': {
        const arg = plainArg(this.state, this.braced, node, 'TextArgument', /^\\author[ \t]*\{$/);
        if (!arg) this.uncertain = true;
        else this.authors.push(arg);
        break;
      }
      case 'Date': {
        const arg = plainArg(this.state, this.braced, node, 'ShortTextArgument', /^\\date[ \t]*\{$/) ?? plainArg(this.state, this.braced, node, 'TextArgument', /^\\date[ \t]*\{$/);
        this.hasDate = true;
        if (!arg) this.uncertain = true;
        else this.date = arg;
        break;
      }
      case 'Affil':
      case 'Affiliation':
        this.uncertain = true;
        break;
      default:
        break;
    }
  }
}

function piecesOf(state: EditorState, braced: Braced, node: SyntaxNode | null, out: Piece[], depth = 0): boolean {
  if (!node) return true;
  if (depth > 20) return false;
  const slice = (n: { from: number; to: number }) => state.sliceDoc(n.from, n.to);
  for (let child = node.firstChild; child; child = child.nextSibling) {
    switch (child.name) {
      case 'Normal':
        out.push({ kind: 'text', text: slice(child) });
        break;
      case 'Whitespace':
      case 'NewLine':
        out.push({ kind: 'text', text: ' ' });
        break;
      case 'Comment':
        break;
      case 'Tilde':
        out.push({ kind: 'text', text: '\u00a0' });
        break;
      case 'NonEmptyGroup': {
        const open = child.firstChild;
        const close = child.lastChild;
        if (open?.name !== 'OpenBrace' || close?.name !== 'CloseBrace') return false;
        if (!piecesOf(state, braced, child.getChild('LongArg'), out, depth + 1)) return false;
        break;
      }
      case 'Command':
        if (!commandPieces(state, braced, child, out, depth)) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

function commandPieces(state: EditorState, braced: Braced, command: SyntaxNode, out: Piece[], depth: number): boolean {
  const inner = command.firstChild;
  if (!inner || inner.nextSibling) return false;
  const slice = (n: { from: number; to: number }) => state.sliceDoc(n.from, n.to);
  if (inner.name === 'KnownCtrlSym') {
    const sym = inner.firstChild;
    if (sym?.name !== 'LineBreak') return false;
    out.push({ kind: 'break' });
    return true;
  }
  if (inner.name === 'KnownCommand') {
    const styled = inner.firstChild;
    if (!styled || !PLAIN_STYLES.has(styled.name) || styled.nextSibling) return false;
    const argNode = styled.getChild('TextArgument');
    const arg = braced(argNode);
    if (!argNode || !arg || arg.close.to !== styled.to || !/^\\[A-Za-z]+[ \t]*\{$/.test(state.sliceDoc(styled.from, arg.from))) return false;
    return piecesOf(state, braced, argNode.getChild('LongArg'), out, depth + 1);
  }
  if (inner.name !== 'UnknownCommand') return false;
  const ctrl = inner.firstChild;
  if (!ctrl) return false;
  const name = slice(ctrl);
  const rest: SyntaxNode[] = [];
  for (let n = ctrl.nextSibling; n; n = n.nextSibling) rest.push(n);
  const onlySpace = rest.every((n) => n.name === 'Whitespace');
  if (ctrl.name === 'CtrlSym') {
    const text = ESCAPED[name];
    if (text === undefined || !onlySpace) return false;
    out.push({ kind: 'text', text });
    if (rest.length > 0) out.push({ kind: 'text', text: ' ' });
    return true;
  }
  if (name === '\\and' && onlySpace) {
    out.push({ kind: 'and' });
    return true;
  }
  if (name === '\\today' && onlySpace) {
    out.push({ kind: 'today' });
    return true;
  }
  if (name === '\\thanks') {
    const args = rest.filter((n) => n.name !== 'Whitespace');
    if (args.length !== 1 || args[0]?.name !== 'TextArgument' || !braced(args[0]) || args[0] !== rest[rest.length - 1]) return false;
    out.push({ kind: 'thanks' });
    return true;
  }
  return false;
}

function ligatures(text: string): string {
  return text.replace(/---/g, '—').replace(/--/g, '–').replace(/``/g, '“').replace(/''/g, '”');
}

function linesOf(pieces: readonly Piece[]): Run[][] {
  const lines: Run[][] = [];
  let line: Run[] = [];
  let text = '';
  const flush = () => {
    if (text !== '') line.push({ kind: 'text', text });
    text = '';
  };
  const endLine = () => {
    flush();
    const cleaned: Run[] = [];
    for (const r of line) {
      if (r.kind !== 'text') cleaned.push(r);
      else {
        const t = shownText(ligatures(r.text).replace(/\u00a0/g, '\ue000'), SHOWN_LINE_LENGTH).replace(/\ue000/g, '\u00a0');
        if (t !== '') cleaned.push({ kind: 'text', text: t });
      }
    }
    if (cleaned.length > 0) lines.push(cleaned);
    line = [];
  };
  for (const p of pieces) {
    if (p.kind === 'text') text += p.text;
    else if (p.kind === 'break') endLine();
    else if (p.kind === 'and') continue;
    else {
      flush();
      line.push(p);
    }
  }
  endLine();
  return lines;
}

function partOf(state: EditorState, braced: Braced, arg: Arg, allowAnd: boolean): Part[] | null {
  const pieces: Piece[] = [];
  if (!piecesOf(state, braced, arg.inner, pieces)) return null;
  if (!allowAnd && pieces.some((p) => p.kind === 'and')) return null;
  const groups: Piece[][] = [[]];
  for (const p of pieces) {
    if (p.kind === 'and') groups.push([]);
    else groups.at(-1)?.push(p);
  }
  return groups.map((g) => ({ lines: linesOf(g) })).filter((p) => p.lines.length > 0);
}

function sourceOf(state: EditorState, arg: Arg): { source: string } {
  return { source: shownText(state.sliceDoc(arg.from, arg.to), SHOWN_LINE_LENGTH) };
}

function titleModel(state: EditorState, braced: Braced, collected: TitleCollector): TitleModel | null {
  if (collected.uncertain || !collected.title || collected.authors.length > 1) return null;
  const titleParts = partOf(state, braced, collected.title, false);
  const title: Part = titleParts === null ? sourceOf(state, collected.title) : (titleParts[0] ?? { lines: [] });
  const author = collected.authors[0];
  let authors: TitleModel['authors'] = [];
  if (author) authors = partOf(state, braced, author, true) ?? sourceOf(state, author);
  let date: Part | null;
  if (!collected.hasDate) date = { lines: [[{ kind: 'today' }]] };
  else if (!collected.date) date = null;
  else {
    const parts = partOf(state, braced, collected.date, false);
    date = parts === null ? sourceOf(state, collected.date) : (parts[0] ?? null);
  }
  return { title, authors, date, clickable: { title: true, author: author !== undefined, date: collected.date !== null } };
}

function argumentsBefore(state: EditorState, pos: number): { title: Arg | null; author: Arg | null; date: Arg | null } {
  const braced: Braced = (arg) => {
    const open = arg?.firstChild;
    const close = arg?.lastChild;
    if (!arg || !open || !close || open === close || open.name !== 'OpenBrace' || close.name !== 'CloseBrace') return null;
    if (open.from !== arg.from || close.to !== arg.to) return null;
    return { open, close, from: open.to, to: close.from };
  };
  const collected = new TitleCollector(state, braced);
  syntaxTree(state).iterate({
    to: pos,
    enter(ref) {
      switch (ref.name) {
        case 'Comment':
        case 'VerbatimContent':
        case 'NewCommand':
        case 'RenewCommand':
        case 'Def':
        case 'NewEnvironment':
          return false;
        case 'Title':
        case 'Author':
        case 'Date':
          if (ref.to <= pos) collected.add(ref.node);
          return false;
        default:
          return undefined;
      }
    },
  });
  return { title: collected.title, author: collected.authors[0] ?? null, date: collected.date };
}

function goToArgument(view: EditorView, dom: HTMLElement, part: 'title' | 'author' | 'date'): void {
  let at: number;
  try {
    at = view.posAtDOM(dom);
  } catch {
    return;
  }
  const arg = argumentsBefore(view.state, at)[part];
  if (!arg) return;
  const fold = preambleFold(view.state, syntaxTree(view.state));
  const inFold = fold !== null && fold.from <= arg.from && arg.from <= fold.to ? fold : null;
  view.dispatch({
    selection: { anchor: arg.from },
    effects: inFold ? openPreamble.of({ from: inFold.from, to: inFold.to }) : [],
    userEvent: 'select',
    scrollIntoView: true,
  });
  view.focus();
}

export class TitleBlockWidget extends WidgetType {
  readonly key: string;

  constructor(
    readonly model: TitleModel,
    readonly texts: { name: string; today: string; thanks: string },
  ) {
    super();
    this.key = JSON.stringify([model, texts]);
  }

  override eq(other: TitleBlockWidget): boolean {
    return other.key === this.key;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'cm-ol-visual-titleBlock';
    dom.setAttribute('role', 'group');
    dom.setAttribute('aria-label', this.texts.name);
    dom.dir = 'auto';
    const { model } = this;
    dom.append(this.part('div', 'cm-ol-visual-title', model.title, model.clickable.title ? 'title' : null));
    const authors = model.authors;
    if ('source' in authors) dom.append(this.part('div', 'cm-ol-visual-authors', authors, model.clickable.author ? 'author' : null));
    else if (authors.length > 0) {
      const box = document.createElement('div');
      box.className = 'cm-ol-visual-authors';
      if (model.clickable.author) box.dataset['part'] = 'author';
      for (const a of authors) box.append(this.part('span', 'cm-ol-visual-author', a, null));
      dom.append(box);
    }
    if (model.date) dom.append(this.part('div', 'cm-ol-visual-date', model.date, model.clickable.date ? 'date' : null));
    dom.addEventListener('mousedown', (event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-part]') : null;
      if (event.button !== 0 || !target || !dom.contains(target)) return;
      event.preventDefault();
      goToArgument(view, dom, target.dataset['part'] as 'title' | 'author' | 'date');
    });
    return dom;
  }

  private part(tag: 'div' | 'span', cls: string, part: Part, clickable: 'title' | 'author' | 'date' | null): HTMLElement {
    const el = document.createElement(tag);
    el.className = cls;
    if (clickable) el.dataset['part'] = clickable;
    if ('source' in part) {
      const source = document.createElement('span');
      source.className = 'cm-ol-visual-titleSource';
      source.textContent = part.source;
      el.append(source);
      return el;
    }
    part.lines.forEach((line, i) => {
      if (i > 0) el.append(document.createElement('br'));
      for (const run of line) {
        if (run.kind === 'text') el.append(document.createTextNode(run.text));
        else if (run.kind === 'today') {
          const today = document.createElement('span');
          today.className = 'cm-ol-visual-today';
          today.textContent = this.texts.today;
          el.append(today);
        } else {
          const mark = document.createElement('sup');
          mark.className = 'cm-ol-visual-thanks';
          mark.textContent = '*';
          mark.title = this.texts.thanks;
          mark.setAttribute('aria-label', this.texts.thanks);
          mark.setAttribute('role', 'img');
          el.append(mark);
        }
      }
    });
    return el;
  }

  override ignoreEvent(event: Event): boolean {
    return event.target instanceof Element && event.target.closest('[data-part]') !== null;
  }
}

export function titleWalker(kit: BuildKit): { enter(node: SyntaxNode): void } {
  const { state, texts } = kit;
  const fold = preambleFold(state, kit.tree);
  if (fold) {
    const c = kit.construct(fold.from, fold.to);
    c.revealed = (s) => preambleRevealed(s, fold.from, fold.to);
    kit.hide(c, fold.from, fold.to, new PreambleWidget(texts.preamble(fold.lines), texts.showPreamble), true);
  }
  const collected = new TitleCollector(state, kit.braced);
  let maketitles = 0;
  return {
    enter(node) {
      if (node.name !== 'Maketitle') {
        collected.add(node);
        return;
      }
      maketitles++;
      if (maketitles > 1 || state.sliceDoc(node.from, node.to) !== '\\maketitle' || !kit.aloneOnLine(node)) return;
      if (fold && node.from <= fold.to) return;
      const model = titleModel(state, kit.braced, collected);
      if (!model) return;
      const line = state.doc.lineAt(node.from);
      const c = kit.construct(line.from, line.to);
      kit.hide(c, line.from, line.to, new TitleBlockWidget(model, { name: texts.titleBlock, today: texts.today, thanks: texts.thanksLeftOut }), true);
    },
  };
}

const light = editorPalettes.light;
const dark = editorPalettes.dark;

export const titleTheme = EditorView.baseTheme({
  '.cm-ol-visual-preamble': { padding: '0.15em 0', borderBottom: '1px dashed' },
  '&light .cm-ol-visual-preamble': { borderColor: light.border },
  '&dark .cm-ol-visual-preamble': { borderColor: dark.border },
  '.cm-ol-visual-preambleButton': {
    font: 'inherit',
    fontSize: '0.85em',
    background: 'none',
    border: 'none',
    padding: '0.1em 0.25em',
    margin: '0',
    cursor: 'pointer',
    borderRadius: '4px',
  },
  '&light .cm-ol-visual-preambleButton': { color: light.mutedForeground },
  '&dark .cm-ol-visual-preambleButton': { color: dark.mutedForeground },
  '.cm-ol-visual-preambleButton:focus-visible': { outline: '2px solid', outlineOffset: '1px' },
  '.cm-ol-visual-preambleIcon': { display: 'inline-block', width: '1.1em' },
  '.cm-ol-visual-titleBlock': { textAlign: 'center', padding: '0.6em 0 0.8em', whiteSpace: 'normal' },
  '.cm-ol-visual-title': { fontSize: '1.6em', fontWeight: '700', lineHeight: '1.3' },
  '.cm-ol-visual-authors': { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', columnGap: '2.5em', rowGap: '0.4em', marginTop: '0.5em' },
  '.cm-ol-visual-author': { display: 'inline-block' },
  '.cm-ol-visual-date': { marginTop: '0.4em' },
  '.cm-ol-visual-today': { fontStyle: 'italic' },
  '&light .cm-ol-visual-today': { color: light.mutedForeground },
  '&dark .cm-ol-visual-today': { color: dark.mutedForeground },
  '.cm-ol-visual-thanks': { fontSize: '0.7em', paddingInlineStart: '0.1em' },
  '.cm-ol-visual-titleSource': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace', fontSize: '0.8em', fontWeight: '400' },
  '.cm-ol-visual-titleBlock [data-part]': { cursor: 'text' },
});
