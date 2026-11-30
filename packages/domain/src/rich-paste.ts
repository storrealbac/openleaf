/*
 * Formatted text (the clipboard's HTML, already turned into a tree of
 * RichNodes by the browser's parser in the editor) made into LaTeX, for
 * "paste with formatting" (M4h, Task 6). Pure: no HTML text, no DOM.
 *
 * Adapted from Overleaf (AGPL-3.0), commit e039ad26c5bf5422eb57b89fc7e57c75055e631d:
 *   services/web/frontend/js/features/source-editor/extensions/visual/paste-html.ts
 * The mapping follows that file's selectors (which element and which style
 * becomes which command, a bold or italic style overriding the tag, the
 * escaping of URL characters for \href, `rowspan` filled with empty cells
 * below, the list indentation of four spaces). Overleaf rewrites the DOM in
 * place and reads its text; here the tree is walked once and the LaTeX is
 * written afresh, with lazily opened commands (no empty `\textbf{}`),
 * collapsed white space and the limits below.
 *
 * Mapping:
 *   b, strong; any element with font-weight bold, bolder or 600 and more -> \textbf{}
 *   i, em; any element with font-style italic or oblique             -> \textit{} (not \emph:
 *     \emph inside \emph turns upright, and pasted italics are meant italic)
 *     (a font-weight or font-style in the style attribute decides over the tag:
 *     `<b style="font-weight:normal">`, as Google Docs writes it, is not bold)
 *   u -> \underline{}; code, tt, kbd, samp -> \texttt{}
 *   sup, sub; vertical-align super or sub -> \textsuperscript{}, \textsubscript{}
 *   h1 h2 h3 h4 -> \section \subsection \subsubsection \paragraph (at the top
 *     level only; in a list, quote, cell or link they are a paragraph); h5, h6: a paragraph
 *   p, div and other blocks -> paragraphs (a blank line between them)
 *   br -> `\\` and a line break; two or more in a row -> a new paragraph; none
 *     at the start or end of a paragraph
 *   ul, ol, li (nested) -> itemize, enumerate, \item (four spaces per level);
 *     empty items and empty lists are left out
 *   a href -> \href{url}{text} when the URL is http:, https: or mailto:
 *     (\ { } ~ ^ white space and control characters percent-encoded, written
 *     `\%XX`; % and # written `\%` and `\#`, which hyperref reads as % and #,
 *     so no bare % can start a comment); any other link is its text. A link
 *     inside a link is text.
 *   blockquote -> quote; pre -> verbatim (its text as it is, one leading line
 *     break dropped as HTML drops it); when the text holds `\end{verbatim}`,
 *     or the pre is in a cell or a heading, its lines in \texttt{} instead
 *   table, tr, td, th -> tabular with one `l` per column; colspan ->
 *     \multicolumn{n}{l}{}; rowspan -> empty cells below; th -> \textbf{};
 *     caption -> a paragraph before the table; a table in a cell -> its text
 *   everything else -> its content (unwrapped)
 * Dropped and named in `dropped` (once each, in order): image (img, picture,
 * svg, canvas), media (video, audio), script (script, noscript), style,
 * comment (an element whose tag is `#comment`: the editor may pass HTML
 * comments so), form-control (input, select, textarea, button, option,
 * optgroup, datalist, output, progress, meter), iframe (iframe, frame,
 * frameset), embed (object, embed, applet), math (MathML: its text is not
 * the formula). Left out without a name: head, meta, link, title, base, template.
 *
 * Text: every character LaTeX treats specially is escaped (escapeLatex); < > |
 * are left as they are; a non-breaking space becomes `~`; quotes and dashes
 * stay the characters they are; runs of white space collapse to one space
 * and none is kept at the start or end of a paragraph, as HTML shows it;
 * control characters and zero-width spaces are removed. The same command
 * nested in itself is written once. A line that would start with `[` or `*`
 * after `\\` or `\item` gets `{}` first, so it is not read as an option.
 *
 * In mathematics (opts.inMath): only the text, with no command, every block
 * and break a space (a blank line ends mathematics), escaped for math mode.
 *
 * Safety: nothing in a text node, an href or another attribute can make a
 * command that the mapping does not write: text is escaped, URLs are
 * percent-encoded (no brace, no bare %, no backslash but in `\%` and `\#`), verbatim is used only when its
 * text cannot end it, and only `href` and `style` are read.
 *
 * Limits on untrusted input: elements nested deeper than MAX_PASTE_DEPTH, and
 * everything after MAX_PASTE_TEXT characters of text or MAX_PASTE_ITEMS list
 * items and table cells, are pasted as plain text (escaped, paragraphs kept).
 * The walk is iterative beyond the depth limit, so a deep tree cannot exhaust
 * the stack; the time is linear in the size of the tree.
 */

export type RichNode =
  | { kind: 'text'; text: string }
  | { kind: 'element'; tag: string; attrs: Readonly<Record<string, string>>; children: readonly RichNode[] };
export interface RichPasteResult { latex: string; packages: readonly string[]; dropped: readonly string[] }

export const MAX_PASTE_DEPTH = 100;
export const MAX_PASTE_TEXT = 1_000_000;
export const MAX_PASTE_ITEMS = 10_000;

const TEXT_SPECIAL: ReadonlyMap<string, string> = new Map([
  ['\\', '\\textbackslash{}'], ['{', '\\{'], ['}', '\\}'], ['$', '\\$'], ['&', '\\&'], ['#', '\\#'], ['_', '\\_'], ['%', '\\%'],
  ['~', '\\textasciitilde{}'], ['^', '\\textasciicircum{}'],
]);
const MATH_SPECIAL: ReadonlyMap<string, string> = new Map([
  ['\\', '\\backslash{}'], ['{', '\\{'], ['}', '\\}'], ['$', '\\$'], ['&', '\\&'], ['#', '\\#'], ['_', '\\_'], ['%', '\\%'],
  ['~', '\\sim{}'], ['^', '\\hat{}'],
]);

/** `text` with every character LaTeX treats specially in text (\ { } $ & # _ % ~ ^) escaped, and nothing else changed. */
export function escapeLatex(text: string): string {
  return text.replace(/[\\{}$&#_%~^]/g, (c) => TEXT_SPECIAL.get(c) ?? c);
}

const DROPPED: ReadonlyMap<string, string> = new Map([
  ['img', 'image'], ['picture', 'image'], ['svg', 'image'], ['canvas', 'image'],
  ['video', 'media'], ['audio', 'media'],
  ['script', 'script'], ['noscript', 'script'], ['style', 'style'], ['#comment', 'comment'],
  ['input', 'form-control'], ['select', 'form-control'], ['textarea', 'form-control'], ['button', 'form-control'], ['option', 'form-control'],
  ['optgroup', 'form-control'], ['datalist', 'form-control'], ['output', 'form-control'], ['progress', 'form-control'], ['meter', 'form-control'],
  ['iframe', 'iframe'], ['frame', 'iframe'], ['frameset', 'iframe'],
  ['object', 'embed'], ['embed', 'embed'], ['applet', 'embed'],
  ['math', 'math'],
  ['head', ''], ['meta', ''], ['link', ''], ['title', ''], ['base', ''], ['template', ''],
]);
const BLOCKS: ReadonlySet<string> = new Set([
  'p', 'div', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'address', 'figure', 'figcaption', 'dl', 'dt', 'dd',
  'center', 'details', 'summary', 'hgroup', 'fieldset', 'legend', 'form', 'body', 'html', 'hr', 'caption', 'li', 'ul', 'ol', 'menu',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'colgroup', 'col',
]);
const HEADINGS: ReadonlyMap<string, string> = new Map([['h1', 'section'], ['h2', 'subsection'], ['h3', 'subsubsection'], ['h4', 'paragraph']]);
const INDENT = '    ';

interface State { text: number; items: number; limited: boolean; listDepth: number; dropped: string[]; packages: Set<string>; math: boolean }
interface Frame { key: string; open: string; opened: boolean }

const drop = (st: State, kind: string): void => {
  if (kind !== '' && !st.dropped.includes(kind)) st.dropped.push(kind);
};

/**
 * Where text goes: a document, a list item or a quote (block: paragraphs and
 * blocks), or a cell, a heading's argument or a formula (inline: one line).
 */
class Flow {
  private blocks: { text: string; list: boolean }[] = [];
  private buf = '';
  private has = false;
  private space = false;
  private breaks = 0;
  private readonly frames: Frame[];

  constructor(readonly mode: 'block' | 'inline', readonly kind: 'doc' | 'item' | 'quote' | 'inline', inherited: readonly Frame[], private readonly st: State) {
    this.frames = inherited.map((f) => ({ key: f.key, open: f.open, opened: false }));
  }

  child(mode: 'block' | 'inline', kind: 'item' | 'quote' | 'inline'): Flow {
    return new Flow(mode, kind, this.frames, this.st);
  }

  text(raw: string): void {
    const st = this.st;
    const special = st.math ? MATH_SPECIAL : TEXT_SPECIAL;
    st.text += raw.length;
    let run = '';
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12) {
        if (run !== '') {
          this.content(run);
          run = '';
        }
        if (this.has) this.space = true;
        continue;
      }
      if (c === 0xa0) run += '~';
      else if (c === 0x200b || c < 32 || c === 0x7f) continue;
      else {
        const ch = raw[i] as string;
        run += special.get(ch) ?? ch;
      }
    }
    if (run !== '') this.content(run);
    if (st.text > MAX_PASTE_TEXT) st.limited = true;
  }

  private content(run: string): void {
    if (this.breaks > 0) {
      const b = this.breaks;
      this.breaks = 0;
      if (b >= 2) this.endParagraph();
      else {
        this.buf += '\\\\\n';
        this.space = false;
        if (run.startsWith('[') || run.startsWith('*')) this.buf += '{}';
      }
    }
    if (this.space) {
      if (this.has) this.buf += ' ';
      this.space = false;
    }
    for (const f of this.frames) {
      if (f.opened) continue;
      this.buf += f.open;
      f.opened = true;
      if (f.key === 'href') this.st.packages.add('hyperref');
    }
    this.buf += run;
    this.has = true;
  }

  /** A command around what follows, opened at the first character; null when the same one is already open. */
  push(key: string, open: string): Frame | null {
    if (this.frames.some((f) => f.key === key)) return null;
    const f = { key, open, opened: false };
    this.frames.push(f);
    return f;
  }

  pop(f: Frame | null): void {
    if (!f) return;
    const i = this.frames.lastIndexOf(f);
    if (i < 0) return;
    this.frames.splice(i, 1);
    if (f.opened) this.buf += '}';
  }

  br(): void {
    if (this.mode === 'inline') this.boundary();
    else if (this.has) this.breaks++;
  }

  boundary(): void {
    if (this.mode === 'block') this.endParagraph();
    else if (this.has) this.space = true;
  }

  endParagraph(): void {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i] as Frame;
      if (f.opened) {
        this.buf += '}';
        f.opened = false;
      }
    }
    if (this.has) this.blocks.push({ text: this.buf, list: false });
    this.buf = '';
    this.has = false;
    this.space = false;
    this.breaks = 0;
  }

  block(text: string, list: boolean): void {
    this.endParagraph();
    if (text !== '') this.blocks.push({ text, list });
  }

  result(): string {
    if (this.mode === 'inline') {
      for (let i = this.frames.length - 1; i >= 0; i--) {
        const f = this.frames[i] as Frame;
        if (f.opened) {
          this.buf += '}';
          f.opened = false;
        }
      }
      return this.buf;
    }
    this.endParagraph();
    let out = '';
    this.blocks.forEach((b, i) => {
      const prev = this.blocks[i - 1];
      if (prev) out += this.kind === 'item' && (prev.list || b.list) ? '\n' : '\n\n';
      out += b.text;
    });
    return out;
  }
}

const attr = (node: { attrs: Readonly<Record<string, string>> }, name: string): string | undefined => {
  const attrs = node.attrs as Record<string, unknown> | undefined;
  if (!attrs || !Object.hasOwn(attrs, name)) return undefined;
  const v = attrs[name];
  return typeof v === 'string' ? v : undefined;
};

function styleOf(css: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!css) return out;
  for (const decl of css.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const k = decl.slice(0, i).trim().toLowerCase();
    const v = decl.slice(i + 1).trim().toLowerCase().replace(/\s*!important$/, '');
    if (k !== '') out.set(k, v);
  }
  return out;
}

const isBoldWeight = (v: string): boolean => v === 'bold' || v === 'bolder' || (/^\d{3}$/.test(v) && Number(v) >= 600);
const isItalicStyle = (v: string): boolean => v === 'italic' || v.startsWith('oblique');

/** The URL for \href, or null when it is not http:, https: or mailto:. */
function safeUrl(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  // As a browser reads an href: no ASCII tab or line break anywhere, no control character or space at either end.
  let url = raw.replace(/[\t\n\r]/g, '');
  let a = 0;
  let b = url.length;
  while (a < b && url.charCodeAt(a) <= 0x20) a++;
  while (b > a && url.charCodeAt(b - 1) <= 0x20) b--;
  url = url.slice(a, b);
  if (!/^(?:https?|mailto):/i.test(url)) return null;
  let out = '';
  for (let i = 0; i < url.length; i++) {
    const ch = url[i] as string;
    const c = url.charCodeAt(i);
    if (ch === '%') out += '\\%';
    else if (ch === '#') out += '\\#';
    // Percent-encoded as `\%XX`: a bare % would start a comment where \href is read inside another argument.
    else if (ch === '\\' || ch === '{' || ch === '}' || ch === '~' || ch === '^' || c <= 0x20 || c === 0x7f) out += `\\%${c.toString(16).toUpperCase().padStart(2, '0')}`;
    else out += ch;
  }
  return out;
}

const elements = (nodes: readonly RichNode[], tags: ReadonlySet<string>): Extract<RichNode, { kind: 'element' }>[] =>
  nodes.flatMap((n) => (n.kind === 'element' && tags.has(n.tag.toLowerCase()) ? [n] : []));

const lead = (t: string): string => (t.startsWith('[') || t.startsWith('*') ? `{}${t}` : t);

const BOUNDARY = Symbol('boundary');

/** The node as plain text into `flow`, without recursion: blocks are paragraphs (or spaces in a line). */
function plain(node: RichNode, flow: Flow, st: State): void {
  const stack: (RichNode | typeof BOUNDARY)[] = [node];
  while (stack.length > 0) {
    const n = stack.pop() as RichNode | typeof BOUNDARY;
    if (n === BOUNDARY) {
      flow.boundary();
      continue;
    }
    if (n.kind === 'text') {
      if (typeof n.text === 'string') flow.text(n.text);
      continue;
    }
    const tag = String(n.tag).toLowerCase();
    const dropped = DROPPED.get(tag);
    if (dropped !== undefined) {
      drop(st, dropped);
      continue;
    }
    if (tag === 'br') {
      flow.br();
      continue;
    }
    const block = BLOCKS.has(tag);
    if (block) stack.push(BOUNDARY);
    const children = Array.isArray(n.children) ? n.children : [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i] as RichNode);
    if (block) stack.push(BOUNDARY);
  }
}

/** The text of a `pre`, as it is: `br` a line break, dropped elements left out. */
function preText(node: RichNode, st: State): string {
  let out = '';
  const stack: RichNode[] = [node];
  while (stack.length > 0) {
    const n = stack.pop() as RichNode;
    if (n.kind === 'text') {
      if (typeof n.text === 'string') out += n.text;
      continue;
    }
    const tag = String(n.tag).toLowerCase();
    const dropped = DROPPED.get(tag);
    if (dropped !== undefined) {
      drop(st, dropped);
      continue;
    }
    if (tag === 'br') out += '\n';
    const children = Array.isArray(n.children) ? n.children : [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i] as RichNode);
  }
  st.text += out.length;
  if (st.text > MAX_PASTE_TEXT) st.limited = true;
  return out;
}

function walk(nodes: readonly RichNode[], flow: Flow, depth: number, st: State): void {
  for (const n of nodes) visit(n, flow, depth, st);
}

function visit(node: RichNode, flow: Flow, depth: number, st: State): void {
  if (node.kind === 'text') {
    if (typeof node.text === 'string') flow.text(node.text);
    return;
  }
  const tag = String(node.tag).toLowerCase();
  const dropped = DROPPED.get(tag);
  if (dropped !== undefined) {
    drop(st, dropped);
    return;
  }
  if (st.math || st.limited || depth >= MAX_PASTE_DEPTH) {
    plain(node, flow, st);
    return;
  }
  const children = Array.isArray(node.children) ? node.children : [];
  if (tag === 'br') {
    flow.br();
    return;
  }

  // The commands this element asks for, by its tag or its style.
  const style = styleOf(attr(node, 'style'));
  const weight = style.get('font-weight');
  const fontStyle = style.get('font-style');
  const valign = style.get('vertical-align');
  const frames: (Frame | null)[] = [];
  if (weight !== undefined ? isBoldWeight(weight) : tag === 'b' || tag === 'strong') frames.push(flow.push('bold', '\\textbf{'));
  if (fontStyle !== undefined ? isItalicStyle(fontStyle) : tag === 'i' || tag === 'em') frames.push(flow.push('italic', '\\textit{'));
  if (tag === 'u') frames.push(flow.push('underline', '\\underline{'));
  if (tag === 'code' || tag === 'tt' || tag === 'kbd' || tag === 'samp') frames.push(flow.push('mono', '\\texttt{'));
  if (valign !== undefined ? valign === 'super' : tag === 'sup') frames.push(flow.push('sup', '\\textsuperscript{'));
  if (valign !== undefined ? valign === 'sub' : tag === 'sub') frames.push(flow.push('sub', '\\textsubscript{'));
  if (tag === 'a') {
    const url = safeUrl(attr(node, 'href'));
    if (url !== null) frames.push(flow.push('href', `\\href{${url}}{`));
  }

  const block = flow.mode === 'block';
  const heading = HEADINGS.get(tag);
  if (block && tag === 'pre') pre(node, flow, st);
  else if (!block && tag === 'pre') prePlain(node, flow, st);
  else if (block && heading !== undefined && flow.kind === 'doc' && !hasFrame(flow, 'href')) {
    flow.endParagraph();
    const arg = flow.child('inline', 'inline');
    walk(children, arg, depth + 1, st);
    const t = arg.result();
    if (t !== '') flow.block(`\\${heading}{${t}}`, false);
  } else if (block && (tag === 'ul' || tag === 'ol')) list(node, tag === 'ul' ? 'itemize' : 'enumerate', flow, depth, st);
  else if (block && tag === 'blockquote') {
    flow.endParagraph();
    const q = flow.child('block', 'quote');
    walk(children, q, depth + 1, st);
    const t = q.result();
    if (t !== '') flow.block(`\\begin{quote}\n${t}\n\\end{quote}`, false);
  } else if (block && tag === 'table') table(node, flow, depth, st);
  else if (BLOCKS.has(tag)) {
    flow.boundary();
    walk(children, flow, depth + 1, st);
    flow.boundary();
  } else walk(children, flow, depth + 1, st);

  for (let i = frames.length - 1; i >= 0; i--) flow.pop(frames[i] ?? null);
}

function hasFrame(flow: Flow, key: string): boolean {
  const f = flow.push(key, '');
  if (f === null) return true;
  flow.pop(f);
  return false;
}

function pre(node: RichNode, flow: Flow, st: State): void {
  let text = preText(node, st).replace(/\r\n?/g, '\n');
  if (text.startsWith('\n')) text = text.slice(1);
  text = withoutControls(text).replace(/\n+$/, '');
  if (text.trim() === '') return;
  if (/\\end\s*\{verbatim\}/.test(text)) {
    flow.endParagraph();
    const f = flow.push('mono', '\\texttt{');
    text.split('\n').forEach((line, i) => {
      if (i > 0) flow.br();
      flow.text(line);
    });
    flow.pop(f);
    flow.endParagraph();
    return;
  }
  flow.block(`\\begin{verbatim}\n${text}\n\\end{verbatim}`, false);
}

/** `text` without control characters (but tab and line break) and zero-width spaces. */
function withoutControls(text: string): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10) || c === 0x7f || c === 0x200b) {
      out += text.slice(from, i);
      from = i + 1;
    }
  }
  return out + text.slice(from);
}

function prePlain(node: RichNode, flow: Flow, st: State): void {
  flow.boundary();
  const f = flow.push('mono', '\\texttt{');
  flow.text(preText(node, st));
  flow.pop(f);
  flow.boundary();
}

const LI = new Set(['li']);

function list(node: Extract<RichNode, { kind: 'element' }>, env: string, flow: Flow, depth: number, st: State): void {
  const children = Array.isArray(node.children) ? node.children : [];
  const count = elements(children, LI).length;
  if (st.items + count > MAX_PASTE_ITEMS) {
    st.limited = true;
    plain(node, flow, st);
    return;
  }
  st.items += count;
  flow.endParagraph();
  const d = st.listDepth;
  st.listDepth++;
  const lines: string[] = [];
  let loose: RichNode[] = [];
  const item = (nodes: readonly RichNode[]): void => {
    const f = flow.child('block', 'item');
    walk(nodes, f, depth + 2, st);
    const t = f.result();
    if (t !== '') lines.push(`${INDENT.repeat(d + 1)}\\item ${lead(t)}`);
  };
  for (const c of children) {
    if (c.kind === 'element' && c.tag.toLowerCase() === 'li') {
      if (loose.length > 0) item(loose);
      loose = [];
      const style = styleOf(attr(c, 'style'));
      const fs: (Frame | null)[] = [];
      const w = style.get('font-weight');
      const it = style.get('font-style');
      if (w !== undefined && isBoldWeight(w)) fs.push(flow.push('bold', '\\textbf{'));
      if (it !== undefined && isItalicStyle(it)) fs.push(flow.push('italic', '\\textit{'));
      item(Array.isArray(c.children) ? c.children : []);
      for (let i = fs.length - 1; i >= 0; i--) flow.pop(fs[i] ?? null);
    } else loose.push(c);
  }
  if (loose.length > 0) item(loose);
  st.listDepth--;
  if (lines.length > 0) {
    const ind = INDENT.repeat(d);
    flow.block(`${ind}\\begin{${env}}\n${lines.join('\n')}\n${ind}\\end{${env}}`, true);
  }
}

const ROW_GROUPS = new Set(['thead', 'tbody', 'tfoot']);
const TR = new Set(['tr']);
const CELLS = new Set(['td', 'th']);
const CAPTION = new Set(['caption']);

function spanOf(v: string | undefined, max: number): number {
  const n = v !== undefined && /^\s*\d{1,6}\s*$/.test(v) ? Number(v) : 1;
  return Math.min(Math.max(n, 1), max);
}

function table(node: Extract<RichNode, { kind: 'element' }>, flow: Flow, depth: number, st: State): void {
  const children = Array.isArray(node.children) ? node.children : [];
  const trs: Extract<RichNode, { kind: 'element' }>[] = [];
  for (const c of children) {
    if (c.kind !== 'element') continue;
    const t = c.tag.toLowerCase();
    if (t === 'tr') trs.push(c);
    else if (ROW_GROUPS.has(t)) trs.push(...elements(Array.isArray(c.children) ? c.children : [], TR));
  }
  const count = trs.reduce((k, tr) => k + elements(Array.isArray(tr.children) ? tr.children : [], CELLS).length, 0);
  if (st.items + count > MAX_PASTE_ITEMS) {
    st.limited = true;
    plain(node, flow, st);
    return;
  }
  st.items += count;
  flow.endParagraph();
  for (const cap of elements(children, CAPTION)) {
    walk(Array.isArray(cap.children) ? cap.children : [], flow, depth + 1, st);
    flow.endParagraph();
  }
  const carry: number[] = [];
  const rows: string[] = [];
  let width = 0;
  let any = false;
  for (const tr of trs) {
    const line: string[] = [];
    let col = 0;
    const skipCarried = (): void => {
      while ((carry[col] ?? 0) > 0) {
        carry[col] = (carry[col] ?? 1) - 1;
        line.push('');
        col++;
      }
    };
    for (const cell of elements(Array.isArray(tr.children) ? tr.children : [], CELLS)) {
      skipCarried();
      const colspan = spanOf(attr(cell, 'colspan'), 100);
      const rowspan = spanOf(attr(cell, 'rowspan'), 1000);
      const cf = flow.child('inline', 'inline');
      const bold = cell.tag.toLowerCase() === 'th' ? cf.push('bold', '\\textbf{') : null;
      walk(Array.isArray(cell.children) ? cell.children : [], cf, depth + 3, st);
      cf.pop(bold);
      const t = cf.result();
      if (t !== '') any = true;
      line.push(colspan > 1 ? `\\multicolumn{${colspan}}{l}{${t}}` : t);
      for (let k = 0; k < colspan; k++) if (rowspan > 1) carry[col + k] = rowspan - 1;
      col += colspan;
    }
    for (let k = col; k < carry.length; k++) {
      if ((carry[k] ?? 0) <= 0) continue;
      while (col < k) {
        line.push('');
        col++;
      }
      carry[k] = (carry[k] ?? 1) - 1;
      line.push('');
      col++;
    }
    if (line.length === 0) continue;
    width = Math.max(width, col);
    rows.push(`${lead(line.join(' & ').trim())} \\\\`);
  }
  if (!any || rows.length === 0) return;
  flow.block(`\\begin{tabular}{${'l'.repeat(width)}}\n${rows.join('\n')}\n\\end{tabular}`, false);
}

/**
 * The LaTeX for formatted text (see the top of this file): `latex` with no
 * line break at its start or end; `packages` the result needs (hyperref for
 * \href), for a note, never added by us; `dropped` the kinds of content left out.
 */
export function richToLatex(nodes: readonly RichNode[], opts?: { inMath?: boolean }): RichPasteResult {
  const st: State = { text: 0, items: 0, limited: false, listDepth: 0, dropped: [], packages: new Set(), math: opts?.inMath === true };
  const root = new Flow(st.math ? 'inline' : 'block', st.math ? 'inline' : 'doc', [], st);
  walk(Array.isArray(nodes) ? nodes : [], root, 0, st);
  return { latex: root.result(), packages: [...st.packages], dropped: st.dropped };
}
