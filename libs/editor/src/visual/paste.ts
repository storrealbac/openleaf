/*
 * Pasting formatted text in the visual mode: the clipboard's HTML, from a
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

export const visualPasteKeys = { plain: 'Mod-Shift-v', options: 'Mod-Alt-v', dismiss: 'Escape' } as const;

export const MAX_PASTE_HTML = 2_000_000;

export const DROPPED_KINDS = ['image', 'media', 'script', 'style', 'comment', 'formControl', 'iframe', 'embed', 'math', 'other'] as const;
export type DroppedKind = (typeof DROPPED_KINDS)[number];

export function droppedKind(kind: string): DroppedKind {
  if (kind === 'form-control') return 'formControl';
  return (DROPPED_KINDS as readonly string[]).includes(kind) ? (kind as DroppedKind) : 'other';
}

export interface PasteTexts {
  control: string;
  menu: string;
  keep: string;
  plain: string;
  pasted: string;
  dropped: Readonly<Record<DroppedKind, string>>;
  needs(packages: string): string;
  options(key: string): string;
  plainDone: string;
}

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
const OPTIONS_KEY_SHOWN = isMac ? '⌥⌘V' : 'Ctrl+Alt+V';

const KEPT_ATTRIBUTES = ['style', 'href', 'colspan', 'rowspan'] as const;

const SKIPPED = new Set(['o:p']);

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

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

function textsOf(nodes: readonly RichNode[]): RichNode[] {
  const out: RichNode[] = [];
  const stack: RichNode[] = [...nodes].reverse();
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (n.kind === 'text') out.push(n);
    else for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i] as RichNode);
  }
  return out;
}

function marker(doc: Document, name: string): Comment | null {
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_COMMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Comment).data.trim() === name) return n as Comment;
  return null;
}

function fragmentOf(doc: Document): DocumentFragment | null {
  const start = marker(doc, 'StartFragment');
  const end = start ? marker(doc, 'EndFragment') : null;
  if (!start || !end || !(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
  const range = doc.createRange();
  range.setStartAfter(start);
  range.setEndBefore(end);
  return range.cloneContents();
}

export const MAX_OPEN_TAGS = 2_000;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const isLetter = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isNameChar = (code: number) => isLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 58;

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

const VS_CODE_TYPES = ['vscode-editor-data', 'application/vnd.code.copymetadata'];

export interface FormattedPaste {
  result: RichPasteResult;
  plain: string;
}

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

const MATH = new Set(['Math', 'DollarMath', 'ParenMath', 'BracketMath', 'EquationEnvironment', 'EquationArrayEnvironment']);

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

interface Pasted {
  from: number;
  to: number;
  plain: string;
  create: (view: EditorView) => TooltipView;
}

const setPasted = StateEffect.define<Pasted | null>();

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

const controls = new WeakMap<EditorView, PasteControl>();
let menuIds = 0;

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

  open(): void {
    this.menu.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.items[0]?.focus();
  }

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

function filtered(state: EditorState, text: string): string {
  let out = text;
  for (const filter of state.facet(EditorView.clipboardInputFilter)) out = filter(out, state);
  return out;
}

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

function announcement(texts: PasteTexts, result: RichPasteResult): string {
  const parts = [texts.pasted];
  const kinds = [...new Set(result.dropped.map(droppedKind))];
  for (const kind of kinds) parts.push(texts.dropped[kind]);
  if (result.packages.length > 0) parts.push(texts.needs(result.packages.map((p) => `\\usepackage{${p}}`).join(', ')));
  parts.push(texts.options(OPTIONS_KEY_SHOWN));
  return parts.join(' ');
}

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

const plainUntil = new WeakMap<EditorView, number>();
const PLAIN_KEY_LAPSE_MS = 1000;

const isPlainKey = (event: KeyboardEvent): boolean => {
  if (!(isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || !event.shiftKey || event.altKey) return false;
  const key = event.key.toLowerCase();
  return key === 'v' || (!/^[a-z]$/.test(key) && event.code === 'KeyV');
};

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Shift', 'Alt', 'AltGraph']);

const openOptions: Command = (view) => {
  const control = view.state.field(pastedField, false) ? controls.get(view) : undefined;
  if (!control) return false;
  control.open();
  return true;
};

const dismiss: Command = (view) => {
  if (!view.state.field(pastedField, false)) return false;
  view.dispatch({ effects: setPasted.of(null) });
  return true;
};

const pasteKeymap: readonly KeyBinding[] = [
  { key: visualPasteKeys.options, run: openOptions },
  { key: visualPasteKeys.dismiss, run: dismiss },
];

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

export function visualPaste(texts: PasteTexts | undefined): Extension {
  return [pasteTexts.of(texts ?? ENGLISH_PASTE_TEXTS), pastedField, keymap.of(pasteKeymap), pasteKeyObserver, pasteHandlers, pasteTheme];
}
