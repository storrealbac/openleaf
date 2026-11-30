/*
 * Pasting formatted text in the visual mode (M4h, Part 2, Task 6): the clipboard's HTML, from a
 * word processor or a web page, arrives as LaTeX; a small control after the paste offers "Keep
 * formatting" and "Paste as plain text"; Mod-Shift-v pastes the plain text directly. In source
 * mode none of this is installed: paste is CodeMirror's own.
 *
 * Adapted from Overleaf (AGPL-3.0), commit e039ad26c5bf5422eb57b89fc7e57c75055e631d, under
 * services/web/frontend/js/features/source-editor/:
 *   extensions/visual/paste-html.ts (the paste handler: only `text/html`, not VS Code's, not a
 *     lone code block, the plain text when the conversion adds no formatting)
 *   extensions/visual/pasted-content.tsx, components/paste-html/pasted-content-menu.tsx (the
 *     control at the end of the pasted text, its two choices, gone on the next change)
 * Changed: the conversion is the domain's (`richToLatex`, packages/domain/src/rich-paste.ts)
 * over a tree read from the parsed HTML, never the DOM rewritten in place; inside a formula the
 * conversion runs in math mode (Overleaf pastes the plain text there); "plain text" replaces
 * the pasted range as one more undo step (Overleaf undoes and pastes again); the control is
 * plain DOM in a CodeMirror tooltip (Overleaf renders a React popover in a widget), reachable by
 * a key (Overleaf's has a TODO for the keyboard), and announced with what was left out and what
 * the result needs; it also goes when the cursor leaves the pasted range, and stays through a
 * collaborator's change elsewhere. See NOTICE.md.
 *
 * When the formatted path is taken, and when CodeMirror's ordinary paste (the plain text,
 * unchanged), is decided by `formattedPaste` below, rule by rule.
 *
 * Safety. The HTML is parsed with DOMParser into a new document that has no browsing context:
 * the HTML standard runs no script in it (scripting is disabled for it, so neither `<script>`
 * nor an `onerror` attribute runs), fetches no image, style sheet, frame or other resource for
 * it, and none of its nodes is ever adopted into the page or assigned as markup to anything in
 * it. Only text, tag names and four attributes (`style`, `href`, `colspan`, `rowspan`) are read
 * from it, into plain objects; the domain's converter escapes all text and writes only the
 * commands of its mapping. The work is bounded: HTML longer than MAX_PASTE_HTML characters is
 * pasted as plain text, the walk over the parsed tree is iterative, and the converter applies
 * its own limits (depth, text, items).
 */
import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorSelection, Facet, StateEffect, StateField, Transaction, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, showTooltip, type Command, type KeyBinding, type TooltipView } from '@codemirror/view';
import { richToLatex, type RichNode, type RichPasteResult } from '@core/domain';
import type { SyntaxNode } from '@lezer/common';
import { editorPalettes } from '../theme';

/**
 * The keys of the visual mode's paste (Ctrl on Linux and Windows, Cmd on macOS):
 * - `plain` (Mod-Shift-v): the next paste is the clipboard's plain text. The key itself does
 *   not paste: it marks the paste that the browser's own Ctrl-Shift-V (Chrome, Edge, Firefox;
 *   Cmd-Shift-V in Chrome on macOS) makes right after it, so the clipboard is never read
 *   without a paste event. Where the browser makes no paste for it (Safari, whose key is
 *   Cmd-Alt-Shift-V and gives only plain text anyway), the mark lapses after a second.
 * - `options` (Mod-Alt-v): moves the focus into the control shown after a formatted paste.
 * - Escape, while the control is shown and the focus is in the text: dismisses it.
 */
export const visualPasteKeys = { plain: 'Mod-Shift-v', options: 'Mod-Alt-v', dismiss: 'Escape' } as const;

/**
 * The paste keys a key-binding mode keeps for itself inside the editor, on Linux and Windows
 * (on macOS Mod is Cmd, which neither binds). Read from @replit/codemirror-vim 6.4.0 (its core's
 * default key map and key names) and @replit/codemirror-emacs 6.1.0:
 * - Vim: Escape in insert mode leaves insert mode (in normal mode it reaches the editor's keys);
 *   `<C-S-V>` and `<C-A-v>` are not bound (only `<C-v>`, visual block).
 * - Emacs: Escape is its Meta prefix (and `unsetTransientMark`); C-v and M-v page, C-S-v and
 *   C-M-v are not bound.
 * The control also goes when the cursor leaves the pasted text or on the next edit, so it never
 * needs Escape. None of the keys is an app window shortcut (Mod-s, Mod-Enter, Mod-k,
 * Mod-Shift-p), the editor's (Mod-b, Mod-i, Mod-., Mod-Alt-., Mod-Alt-,, Mod-Alt-Enter,
 * Mod-Alt-n/p/o/m) or one of CodeMirror's keymaps that the editor installs (Escape there
 * simplifies a selection; the control's Escape runs only while the control is shown).
 */
export const visualPasteKeyCollisions = {
  default: [],
  vim: ['Escape'],
  emacs: ['Escape'],
} as const satisfies Readonly<Record<'default' | 'vim' | 'emacs', readonly string[]>>;

/** HTML longer than this (in UTF-16 code units, about 2 MB of text) is pasted as plain text. */
export const MAX_PASTE_HTML = 2_000_000;

/** The kinds of content the converter leaves out (RichPasteResult.dropped), as the texts name them. */
export const DROPPED_KINDS = ['image', 'media', 'script', 'style', 'comment', 'formControl', 'iframe', 'embed', 'math', 'other'] as const;
export type DroppedKind = (typeof DROPPED_KINDS)[number];

/** The converter's name of a kind left out, as a key of the texts. */
export function droppedKind(kind: string): DroppedKind {
  if (kind === 'form-control') return 'formControl';
  return (DROPPED_KINDS as readonly string[]).includes(kind) ? (kind as DroppedKind) : 'other';
}

/** What the paste says, in the UI language (the `visualPaste` block of the editor catalog). */
export interface PasteTexts {
  /** The control's text and name: "Pasted with formatting". */
  control: string;
  /** The menu's name. */
  menu: string;
  keep: string;
  plain: string;
  /** The first sentence of the announcement after a formatted paste. */
  pasted: string;
  /** One sentence per kind of content left out. */
  dropped: Readonly<Record<DroppedKind, string>>;
  /** What the result needs, e.g. `\usepackage{hyperref}` (said, never added). */
  needs(packages: string): string;
  /** How to reach the control, with the key as the platform writes it. */
  options(key: string): string;
  /** Said after "Paste as plain text". */
  plainDone: string;
}

/** English, for an editor given no texts (tests of single modules). */
export const ENGLISH_PASTE_TEXTS: PasteTexts = {
  control: 'Pasted with formatting',
  menu: 'Paste options',
  keep: 'Keep formatting',
  plain: 'Paste as plain text',
  pasted: 'Pasted with formatting.',
  dropped: {
    image: 'Images were left out.',
    media: 'Video and audio were left out.',
    script: 'Scripts were left out.',
    style: 'Style sheets were left out.',
    comment: 'Comments were left out.',
    formControl: 'Form fields were left out.',
    iframe: 'Embedded pages were left out.',
    embed: 'Embedded objects were left out.',
    math: 'Formulas (MathML) were left out.',
    other: 'Some content was left out.',
  },
  needs: (packages) => `It needs ${packages} in the preamble.`,
  options: (key) => `Paste options: ${key}.`,
  plainDone: 'Pasted as plain text.',
};

export const pasteTexts = Facet.define<PasteTexts, PasteTexts>({ combine: (values) => values.at(-1) ?? ENGLISH_PASTE_TEXTS });

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** The options key as the platform writes it, for the announcement. */
const OPTIONS_KEY_SHOWN = isMac ? '⌥⌘V' : 'Ctrl+Alt+V';

// ---------------------------------------------------------------------------------------
// From HTML to RichNodes

/** The attributes the converter reads; no other is copied. */
const KEPT_ATTRIBUTES = ['style', 'href', 'colspan', 'rowspan'] as const;

/**
 * Elements not passed to the converter at all. `o:p` is Word's paragraph mark, which holds
 * nothing or a lone non-breaking space (it would become a `~` paragraph).
 */
const SKIPPED = new Set(['o:p']);

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

/**
 * The children of `root` as RichNodes: text and elements (lower-case tag, the kept attributes,
 * children), in document order. Comments and processing instructions are left out (Word's
 * conditional comments are not content). Iterative: a deep tree cannot exhaust the stack.
 */
export function richNodesOf(root: Node): RichNode[] {
  const out: RichNode[] = [];
  const stack: { node: Node; into: RichNode[] }[] = [];
  const pushChildren = (parent: Node, into: RichNode[]) => {
    const kids = parent.childNodes;
    for (let i = kids.length - 1; i >= 0; i--) {
      const node = kids[i];
      if (node) stack.push({ node, into });
    }
  };
  pushChildren(root, out);
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { node, into } = item;
    if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_SECTION_NODE) {
      into.push({ kind: 'text', text: (node as CharacterData).data });
      continue;
    }
    if (node.nodeType !== ELEMENT_NODE) continue;
    const element = node as Element;
    const tag = element.localName.toLowerCase();
    if (SKIPPED.has(tag)) continue;
    const attrs: Record<string, string> = {};
    for (const name of KEPT_ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value !== null) attrs[name] = value;
    }
    const children: RichNode[] = [];
    into.push({ kind: 'element', tag, attrs, children });
    pushChildren(element, children);
  }
  return out;
}

/** Every text of `nodes`, in order, with no element: what the converter makes of the same text unformatted. */
function textsOf(nodes: readonly RichNode[]): RichNode[] {
  const out: RichNode[] = [];
  const stack: RichNode[] = [...nodes].reverse();
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (n.kind === 'text') out.push(n);
    else for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i] as RichNode);
  }
  return out;
}

/** The comment node whose text is `name` (Word's and Windows' `<!--StartFragment-->`, `<!--EndFragment-->`). */
function marker(doc: Document, name: string): Comment | null {
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_COMMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Comment).data.trim() === name) return n as Comment;
  return null;
}

/**
 * What lies between `<!--StartFragment-->` and `<!--EndFragment-->` when both are there, in
 * that order: the real selection of a Windows clipboard (Word, and browsers on Windows). The
 * fragment is a copy inside the same parsed document (Range.cloneContents keeps the elements
 * it starts or ends inside, so a cell keeps its row and table). Null otherwise.
 */
function fragmentOf(doc: Document): DocumentFragment | null {
  const start = marker(doc, 'StartFragment');
  const end = start ? marker(doc, 'EndFragment') : null;
  if (!start || !end || !(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
  const range = doc.createRange();
  range.setStartAfter(start);
  range.setEndBefore(end);
  return range.cloneContents();
}

/** More open tags left unclosed than this, and the HTML is not parsed: see `nestsTooDeep`. */
export const MAX_OPEN_TAGS = 2_000;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const isLetter = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isNameChar = (code: number) => isLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 58;

/**
 * Whether the HTML leaves more than MAX_OPEN_TAGS tags open at once, counted in one pass over
 * the string before any parsing. The browser's own parser takes time that grows with the
 * square of the number of unclosed tags (measured in Chromium: 50,000 unclosed `<div>` take 3 s,
 * 200,000 about 45 s, with the page frozen), and no real document nests thousands deep, so such
 * a clipboard is pasted as its plain text. An estimate on purpose: void elements are not
 * counted, an end tag closes one open tag whatever its name.
 */
export function nestsTooDeep(html: string): boolean {
  let depth = 0;
  for (let i = html.indexOf('<'); i >= 0; ) {
    const closing = html.charCodeAt(i + 1) === 47;
    const start = i + (closing ? 2 : 1);
    let end = start;
    if (isLetter(html.charCodeAt(start))) while (end < html.length && isNameChar(html.charCodeAt(end))) end++;
    if (end > start && !VOID_TAGS.has(html.slice(start, end).toLowerCase())) {
      if (closing) depth = depth > 0 ? depth - 1 : 0;
      else if (++depth > MAX_OPEN_TAGS) return true;
    }
    i = html.indexOf('<', Math.max(end, i + 1));
  }
  return false;
}

/** Clipboard types that mark HTML from VS Code: code, not formatted text. */
const VS_CODE_TYPES = ['vscode-editor-data', 'application/vnd.code.copymetadata'];

/** What a formatted paste inserts, and the plain text kept for "Paste as plain text". */
export interface FormattedPaste {
  result: RichPasteResult;
  plain: string;
}

/**
 * The formatted paste for this clipboard, or null for CodeMirror's ordinary paste (its plain
 * text, unchanged). Ordinary when, in this order:
 *  1. there is no `text/html`, or it is empty or only white space;
 *  2. the HTML comes from VS Code (its own clipboard types);
 *  3. the HTML is longer than MAX_PASTE_HTML characters, or leaves more than MAX_OPEN_TAGS tags
 *     open at once (`nestsTooDeep`: the browser's parser would freeze the page on it);
 *  4. the HTML is a CodeMirror editor's drawing (an element of class `cm-line`, `cm-content`
 *     or `cm-editor`): text copied out of this editor, which then is its source;
 *  5. all of its text is in one `pre` or `code` element (code, e.g. LaTeX from a web page);
 *  6. the conversion adds nothing to the text: it equals what the converter makes of the same
 *     text with no element at all (plain text in one block; escaping alone is not formatting);
 *  7. the conversion throws.
 * Otherwise formatted: the HTML between Word's fragment markers when both are present, else
 * its body, converted with `inMath` inside a formula.
 */
export function formattedPaste(data: Pick<DataTransfer, 'types' | 'getData'>, inMath: boolean): FormattedPaste | null {
  const types = [...data.types];
  if (!types.includes('text/html')) return null;
  if (VS_CODE_TYPES.some((t) => types.includes(t))) return null;
  const html = data.getData('text/html');
  if (html.trim() === '' || html.length > MAX_PASTE_HTML || nestsTooDeep(html)) return null;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (doc.querySelector('.cm-line, .cm-content, .cm-editor')) return null;
    const root: ParentNode & Node = fragmentOf(doc) ?? doc.body;
    const text = (root.textContent ?? '').trim();
    const code = root.querySelector('pre, code');
    if (code && text !== '' && (code.textContent ?? '').trim() === text) return null;
    const nodes = richNodesOf(root);
    const result = richToLatex(nodes, { inMath });
    const unformatted = richToLatex(textsOf(nodes), { inMath });
    if (result.latex === unformatted.latex) return null;
    return { result, plain: data.getData('text/plain').replace(/\r\n?/g, '\n') };
  } catch {
    return null;
  }
}

/** Formula containers (as format-tree.ts's MATH). */
const MATH = new Set(['Math', 'DollarMath', 'ParenMath', 'BracketMath', 'EquationEnvironment', 'EquationArrayEnvironment']);

/** Whether `pos` is inside a formula, on both sides (not at its edge). */
export function insideFormula(state: EditorState, pos: number): boolean {
  const tree = ensureSyntaxTree(state, pos, 50);
  if (!tree) return false;
  for (const side of [-1, 1] as const) {
    let found = false;
    for (let n: SyntaxNode | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (MATH.has(n.name) && n.from < pos && pos < n.to) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------
// The pasted range and its control

interface Pasted {
  from: number;
  to: number;
  /** The clipboard's plain text, from the same paste event. */
  plain: string;
  /** The control's constructor, one per paste: CodeMirror keeps a tooltip's view while its `create` is the same. */
  create: (view: EditorView) => TooltipView;
}

const setPasted = StateEffect.define<Pasted | null>();

/**
 * The last formatted paste while its control is shown. Gone on: an edit by the user (any
 * transaction with a user event that changes the text, including undo), a change by anyone
 * else that touches the pasted range (one elsewhere only moves it), a selection that leaves
 * the range or has several ranges, a read-only editor, Escape, a choice in the menu.
 */
const pastedField = StateField.define<Pasted | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    if (next && tr.docChanged) {
      if (tr.annotation(Transaction.userEvent) !== undefined || tr.changes.touchesRange(next.from, next.to)) next = null;
      else {
        const from = tr.changes.mapPos(next.from, 1);
        const to = tr.changes.mapPos(next.to, -1);
        next = from < to ? { ...next, from, to } : null;
      }
    }
    for (const e of tr.effects) if (e.is(setPasted)) next = e.value;
    if (next) {
      const selection = tr.state.selection;
      if (tr.state.readOnly || selection.ranges.length !== 1 || selection.main.from < next.from || selection.main.to > next.to) next = null;
    }
    return next;
  },
  provide: (field) =>
    showTooltip.compute([field], (state) => {
      const pasted = state.field(field);
      return pasted ? { pos: pasted.to, above: false, strictSide: false, create: pasted.create } : null;
    }),
});

/** The control shown in each editor now, for the options key. */
const controls = new WeakMap<EditorView, PasteControl>();
let menuIds = 0;

/**
 * The control: a small button at the end of the pasted text ("Pasted with formatting ▾"),
 * out of the tab order (Tab indents in the editor), reached with Mod-Alt-v or the pointer. It
 * opens a menu of two items, "Keep formatting" and "Paste as plain text" (the second only when
 * the clipboard had plain text): arrows, Home and End move, Enter and Space choose, Escape
 * dismisses the control, Tab closes the menu; each gives the focus back to the text. Every
 * text is set as text content.
 */
class PasteControl implements TooltipView {
  readonly dom: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly menu: HTMLElement;
  private readonly items: HTMLButtonElement[] = [];

  constructor(private readonly view: EditorView) {
    const texts = view.state.facet(pasteTexts);
    const pasted = view.state.field(pastedField, false);
    const id = `cm-ol-paste-menu-${++menuIds}`;
    this.dom = document.createElement('div');
    this.dom.className = 'cm-ol-paste';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-ol-paste-button';
    button.tabIndex = -1;
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', id);
    button.setAttribute('aria-keyshortcuts', isMac ? 'Meta+Alt+V' : 'Control+Alt+V');
    const label = document.createElement('span');
    label.textContent = texts.control;
    const chevron = document.createElement('span');
    chevron.className = 'cm-ol-paste-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '▾';
    button.append(label, chevron);
    // Keep the editor's focus and selection on a pointer press.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => (this.menu.hidden ? this.open() : this.close(true)));
    this.button = button;

    const menu = document.createElement('div');
    menu.id = id;
    menu.className = 'cm-ol-paste-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', texts.menu);
    menu.hidden = true;
    this.menu = menu;
    this.item(texts.keep, 'keep', () => this.keep());
    if (pasted && pasted.plain !== '') this.item(texts.plain, 'plain', () => this.plain());
    menu.addEventListener('keydown', (event) => this.onKey(event));
    // The menu closes when the focus leaves the control (a press elsewhere).
    this.dom.addEventListener('focusout', (event) => {
      const to = event.relatedTarget;
      if (!(to instanceof Node && this.dom.contains(to))) this.close(false);
    });

    this.dom.append(button, menu);
    controls.set(view, this);
  }

  private item(text: string, name: string, run: () => void): void {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'cm-ol-paste-item';
    item.dataset['choice'] = name;
    item.setAttribute('role', 'menuitem');
    item.tabIndex = -1;
    item.textContent = text;
    item.addEventListener('mousedown', (event) => event.preventDefault());
    item.addEventListener('click', run);
    this.items.push(item);
    this.menu.append(item);
  }

  /** Opens the menu with the focus on its first item. */
  open(): void {
    this.menu.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.items[0]?.focus();
  }

  /** Closes the menu; with `refocus`, the focus goes back to the text. */
  close(refocus: boolean): void {
    if (!this.menu.hidden) {
      this.menu.hidden = true;
      this.button.setAttribute('aria-expanded', 'false');
    }
    if (refocus) this.view.focus();
  }

  private onKey(event: KeyboardEvent): void {
    const at = this.items.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => this.items[(to + this.items.length) % this.items.length]?.focus();
    switch (event.key) {
      case 'ArrowDown':
        move(at + 1);
        break;
      case 'ArrowUp':
        move(at < 0 ? -1 : at - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(-1);
        break;
      case 'Escape':
        this.keep();
        break;
      case 'Tab':
        this.close(true);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  /** "Keep formatting": the control goes, the text stays as pasted. */
  private keep(): void {
    this.close(false);
    this.view.dispatch({ effects: setPasted.of(null) });
    this.view.focus();
  }

  private plain(): void {
    this.close(false);
    pasteAsPlainText(this.view);
    this.view.focus();
  }

  destroy(): void {
    if (controls.get(this.view) === this) controls.delete(this.view);
  }
}

/** Text as CodeMirror's own paste filters it (EditorView.clipboardInputFilter). */
function filtered(state: EditorState, text: string): string {
  let out = text;
  for (const filter of state.facet(EditorView.clipboardInputFilter)) out = filter(out, state);
  return out;
}

/** Replaces the pasted range with the clipboard's plain text: one more undo step, the user's edit. Nothing in a read-only editor. */
function pasteAsPlainText(view: EditorView): boolean {
  const pasted = view.state.field(pastedField, false);
  if (!pasted || view.state.readOnly) return false;
  const insert = view.state.toText(filtered(view.state, pasted.plain));
  view.dispatch({
    changes: { from: pasted.from, to: pasted.to, insert },
    selection: EditorSelection.cursor(pasted.from + insert.length),
    userEvent: 'input.paste',
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    effects: [setPasted.of(null), EditorView.announce.of(view.state.facet(pasteTexts).plainDone)],
  });
  return true;
}

/** What is said once after a formatted paste. */
function announcement(texts: PasteTexts, result: RichPasteResult): string {
  const parts = [texts.pasted];
  const kinds = [...new Set(result.dropped.map(droppedKind))];
  for (const kind of kinds) parts.push(texts.dropped[kind]);
  if (result.packages.length > 0) parts.push(texts.needs(result.packages.map((p) => `\\usepackage{${p}}`).join(', ')));
  parts.push(texts.options(OPTIONS_KEY_SHOWN));
  return parts.join(' ');
}

/** Inserts a formatted paste at the selection: one transaction, one undo step, the user's edit (`input.paste`), announced. */
function insertFormatted(view: EditorView, paste: FormattedPaste): void {
  const state = view.state;
  const { from, to } = state.selection.main;
  const insert = state.toText(filtered(state, paste.result.latex));
  const end = from + insert.length;
  const pasted: Pasted = { from, to: end, plain: paste.plain, create: (v) => new PasteControl(v) };
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(end),
    userEvent: 'input.paste',
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    effects: [setPasted.of(insert.length > 0 ? pasted : null), EditorView.announce.of(announcement(state.facet(pasteTexts), paste.result))],
  });
}

/** When the next paste must be plain text (set by the plain key), per editor. */
const plainUntil = new WeakMap<EditorView, number>();
const PLAIN_KEY_LAPSE_MS = 1000;

/**
 * Mod-Shift-v, read from the event itself rather than through a keymap: the key is never
 * taken (its default action is the paste), and the letter is the key's, or the physical V key's
 * where the layout's letter is not Latin.
 */
const isPlainKey = (event: KeyboardEvent): boolean => {
  if (!(isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || !event.shiftKey || event.altKey) return false;
  const key = event.key.toLowerCase();
  return key === 'v' || (!/^[a-z]$/.test(key) && event.code === 'KeyV');
};

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Shift', 'Alt', 'AltGraph']);

/** Mod-Alt-v: the focus into the control's menu, when one is shown. */
const openOptions: Command = (view) => {
  const control = view.state.field(pastedField, false) ? controls.get(view) : undefined;
  if (!control) return false;
  control.open();
  return true;
};

/** Escape in the text: dismisses the control, when one is shown. */
const dismiss: Command = (view) => {
  if (!view.state.field(pastedField, false)) return false;
  view.dispatch({ effects: setPasted.of(null) });
  return true;
};

const pasteKeymap: readonly KeyBinding[] = [
  { key: visualPasteKeys.options, run: openOptions },
  { key: visualPasteKeys.dismiss, run: dismiss },
];

/**
 * Mod-Shift-v marks the paste the browser makes for it as plain; any other key ends the mark.
 * An observer, not a handler: a key that a keymap takes (an arrow, Enter) never reaches the
 * handlers after it, and must end the mark all the same.
 */
const pasteKeyObserver = EditorView.domEventObservers({
  keydown(event, view) {
    if (isPlainKey(event)) plainUntil.set(view, Date.now() + PLAIN_KEY_LAPSE_MS);
    else if (!MODIFIER_KEYS.has(event.key)) plainUntil.delete(view);
  },
});

const pasteHandlers = EditorView.domEventHandlers({
  paste(event, view) {
    const until = plainUntil.get(view);
    plainUntil.delete(view);
    if (until !== undefined && Date.now() <= until) return false;
    const data = event.clipboardData;
    const state = view.state;
    if (!data || state.readOnly || state.selection.ranges.length !== 1) return false;
    const paste = formattedPaste(data, insideFormula(state, state.selection.main.from) && insideFormula(state, state.selection.main.to));
    if (!paste) return false;
    event.preventDefault();
    insertFormatted(view, paste);
    return true;
  },
});

const light = editorPalettes.light;
const dark = editorPalettes.dark;
const sans = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/**
 * Quiet: the tooltip's own frame (CodeMirror adds `cm-tooltip` to the control's element, which
 * the editor theme gives the kit's popover colours and border), small muted text, a focus
 * ring; no animation.
 */
const pasteTheme = EditorView.baseTheme({
  '.cm-ol-paste': { fontFamily: sans, fontSize: '12px', lineHeight: '1.4' },
  '.cm-ol-paste-button': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '1px 6px',
    border: 'none',
    borderRadius: '6px',
    background: 'none',
    font: 'inherit',
    cursor: 'pointer',
  },
  '&light .cm-ol-paste-button': { color: light.mutedForeground },
  '&dark .cm-ol-paste-button': { color: dark.mutedForeground },
  '&light .cm-ol-paste-button:hover, &light .cm-ol-paste-button[aria-expanded="true"]': { color: light.popoverForeground },
  '&dark .cm-ol-paste-button:hover, &dark .cm-ol-paste-button[aria-expanded="true"]': { color: dark.popoverForeground },
  '.cm-ol-paste-menu': { display: 'flex', flexDirection: 'column', padding: '4px', borderTop: '1px solid', minWidth: '12em' },
  '.cm-ol-paste-menu[hidden]': { display: 'none' },
  '&light .cm-ol-paste-menu': { borderTopColor: light.border },
  '&dark .cm-ol-paste-menu': { borderTopColor: dark.border },
  '.cm-ol-paste-item': { textAlign: 'start', padding: '4px 8px', border: 'none', borderRadius: '4px', background: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer' },
  '&light .cm-ol-paste-item:hover, &light .cm-ol-paste-item:focus': { backgroundColor: light.accent },
  '&dark .cm-ol-paste-item:hover, &dark .cm-ol-paste-item:focus': { backgroundColor: dark.accent },
  '.cm-ol-paste-button:focus-visible, .cm-ol-paste-item:focus-visible': { outline: '2px solid', outlineOffset: '1px' },
  '&light .cm-ol-paste-button:focus-visible, &light .cm-ol-paste-item:focus-visible': { outlineColor: light.ring },
  '&dark .cm-ol-paste-button:focus-visible, &dark .cm-ol-paste-item:focus-visible': { outlineColor: dark.ring },
});

/** The visual mode's paste (index.ts installs it only in visual mode). */
export function visualPaste(texts: PasteTexts | undefined): Extension {
  return [pasteTexts.of(texts ?? ENGLISH_PASTE_TEXTS), pastedField, keymap.of(pasteKeymap), pasteKeyObserver, pasteHandlers, pasteTheme];
}
