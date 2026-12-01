import {
  autocompletion,
  insertCompletionText,
  pickedCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource as CodeMirrorCompletionSource,
} from '@codemirror/autocomplete';
import { Facet, Transaction, type EditorState, type Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { latexCompletionSource } from 'codemirror-lang-latex';
import { HIDDEN } from './remote-cursors';

export interface CompletionItem { label: string; detail?: string; info?: string }
export interface CompletionSource {
  labels(): readonly CompletionItem[];
  citations(): readonly CompletionItem[];
  files(kind: 'graphics' | 'tex' | 'bib'): readonly CompletionItem[];
}

export type ArgumentKind = 'label' | 'citation' | 'graphics' | 'tex' | 'bib';

interface CommandSpec { kind: ArgumentKind; list: boolean; multicite?: boolean }

const LABEL_SINGLE = ['ref', 'eqref', 'pageref', 'autoref'];
const LABEL_LIST = ['cref', 'Cref'];
const CITE = [
  'cite', 'Cite', 'nocite',
  'citet', 'citep', 'citealt', 'citealp', 'citeauthor', 'citeyear', 'citeyearpar', 'citenum', 'citefullauthor',
  'Citet', 'Citep', 'Citealt', 'Citealp', 'Citeauthor',
  'parencite', 'Parencite', 'footcite', 'Footcite', 'footcitetext', 'textcite', 'Textcite', 'smartcite', 'Smartcite',
  'supercite', 'autocite', 'Autocite', 'citetitle', 'Citetitle', 'citedate', 'citeurl', 'fullcite', 'footfullcite',
  'notecite', 'Notecite', 'pnotecite', 'Pnotecite', 'fnotecite',
];
const MULTICITE = [
  'cites', 'Cites', 'parencites', 'Parencites', 'footcites', 'footcitetexts', 'textcites', 'Textcites',
  'smartcites', 'Smartcites', 'supercites', 'autocites', 'Autocites',
];

const COMMANDS: ReadonlyMap<string, CommandSpec> = new Map<string, CommandSpec>([
  ...LABEL_SINGLE.map((name) => [name, { kind: 'label', list: false }] as const),
  ...LABEL_LIST.map((name) => [name, { kind: 'label', list: true }] as const),
  ...CITE.map((name) => [name, { kind: 'citation', list: true }] as const),
  ...MULTICITE.map((name) => [name, { kind: 'citation', list: true, multicite: true }] as const),
  ['includegraphics', { kind: 'graphics', list: false }],
  ['input', { kind: 'tex', list: false }],
  ['include', { kind: 'tex', list: false }],
  ['subfile', { kind: 'tex', list: false }],
  ['bibliography', { kind: 'bib', list: true }],
  ['addbibresource', { kind: 'bib', list: false }],
]);

export interface ArgumentContext { kind: ArgumentKind; command: string; from: number; to: number }

const LOOK_BACK = 1_000;
const LOOK_AHEAD = 200;

const NOT_IN_KEY = /[\s,{}%\\]/;
const NOT_IN_PATH = /[\n,{}%\\]/;
const notIn = (kind: ArgumentKind): RegExp => (kind === 'label' || kind === 'citation' ? NOT_IN_KEY : NOT_IN_PATH);

function escaped(text: string, i: number): boolean {
  let n = 0;
  for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) n++;
  return n % 2 === 1;
}

function inComment(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  const text = state.doc.sliceString(Math.max(line.from, pos - 10 * LOOK_BACK), pos);
  for (let i = 0; i < text.length; i++) if (text[i] === '%' && !escaped(text, i)) return true;
  return false;
}

function skipSpace(text: string, i: number): number {
  let breaks = 0;
  let j = i - 1;
  while (j >= 0 && (text[j] === ' ' || text[j] === '\t' || text[j] === '\n' || text[j] === '\r')) {
    if (text[j] === '\n' && ++breaks > 1) return -1;
    j--;
  }
  return j;
}

function skipGroup(text: string, i: number, open: string, close: string): number {
  let braces = 0;
  let same = 0;
  for (let j = i - 1; j >= 0; j--) {
    const c = text[j];
    if (c === '\n' && text[j - 1] === '\n') return -1;
    if (escaped(text, j)) continue;
    if (open !== '{' && c === '}') braces++;
    else if (open !== '{' && c === '{') {
      if (braces === 0) return -1;
      braces--;
    } else if (c === close) same++;
    else if (c === open) {
      if (same === 0) return j;
      same--;
    }
  }
  return -1;
}

export function argumentAt(state: EditorState, pos: number): ArgumentContext | null {
  const start = Math.max(0, pos - LOOK_BACK);
  const text = state.doc.sliceString(start, pos);
  const end = text.length;
  let open = -1;
  for (let i = end - 1; i >= 0; i--) {
    const c = text[i];
    if (c === '{' && !escaped(text, i)) {
      open = i;
      break;
    }
    if (c === '}' || c === '\\' || c === '%') return null;
  }
  if (open < 0) return null;
  const content = text.slice(open + 1);
  if (/\n[ \t]*\n/.test(content)) return null;
  let groups = 0;
  let i = skipSpace(text, open);
  for (;;) {
    if (i < 0) return null;
    const c = text[i];
    if (c === ']') i = skipGroup(text, i, '[', ']');
    else if (c === ')' || c === '}') {
      groups++;
      i = c === ')' ? skipGroup(text, i, '(', ')') : skipGroup(text, i, '{', '}');
    } else break;
    if (i < 0) return null;
    i = skipSpace(text, i);
  }
  if (i >= 0 && text[i] === '*') i--;
  let nameStart = i;
  while (nameStart >= 0 && /[a-zA-Z]/.test(text[nameStart] ?? '')) nameStart--;
  const name = text.slice(nameStart + 1, i + 1);
  if (name === '' || nameStart < 0 || text[nameStart] !== '\\' || escaped(text, nameStart)) return null;
  const spec = COMMANDS.get(name);
  if (!spec || (groups > 0 && !spec.multicite)) return null;
  if (inComment(state, start + nameStart) || inComment(state, pos)) return null;
  const bad = notIn(spec.kind);
  let keyStart = open + 1;
  if (spec.list) {
    const comma = content.lastIndexOf(',');
    if (comma >= 0) keyStart = open + 1 + comma + 1;
  }
  while (keyStart < end && /\s/.test(text[keyStart] ?? '')) keyStart++;
  if (bad.test(text.slice(keyStart))) return null;
  const after = state.doc.sliceString(pos, Math.min(state.doc.length, pos + LOOK_AHEAD));
  let rest = 0;
  while (rest < after.length && !bad.test(after[rest] ?? '')) rest++;
  return { kind: spec.kind, command: name, from: start + keyStart, to: pos + rest };
}

export const MAX_KEY_LENGTH = 200;
export const MAX_DETAIL_LENGTH = 120;
export const MAX_INFO_LENGTH = 500;
export const MAX_ITEMS = 20_000;

function plain(text: unknown, max: number): string {
  if (typeof text !== 'string') return '';
  const cleaned = text.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
  const points = Array.from(cleaned);
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : cleaned;
}

function filePath(command: string, path: string): string {
  if (command === 'input' || command === 'include' || command === 'subfile') return path.replace(/\.tex$/i, '');
  if (command === 'bibliography') return path.replace(/\.bib$/i, '');
  if (command === 'addbibresource') return /\.bib$/i.test(path) ? path : `${path}.bib`;
  return path;
}

type Flavour = 'label' | 'citation' | 'graphics' | 'tex' | 'bibliography' | 'addbibresource';

function flavourOf(context: ArgumentContext): Flavour {
  if (context.kind === 'bib') return context.command === 'bibliography' ? 'bibliography' : 'addbibresource';
  return context.kind;
}

const TYPES: Readonly<Record<Flavour, string>> = {
  label: 'constant',
  citation: 'text',
  graphics: 'namespace',
  tex: 'namespace',
  bibliography: 'namespace',
  addbibresource: 'namespace',
};

const shownLength = new WeakMap<Completion, number>();

function applyKey(key: string, bad: RegExp): (view: EditorView, completion: Completion, from: number, to: number) => void {
  return (view, completion, from, to) => {
    const after = view.state.doc.sliceString(to, Math.min(view.state.doc.length, to + LOOK_AHEAD));
    let rest = 0;
    while (rest < after.length && !bad.test(after[rest] ?? '')) rest++;
    view.dispatch({
      ...insertCompletionText(view.state, key, from, to + rest),
      annotations: [pickedCompletion.of(completion), Transaction.userEvent.of('input.complete')],
    });
  };
}

function toCompletions(items: readonly CompletionItem[], flavour: Flavour): Completion[] {
  const out: Completion[] = [];
  const command = flavour === 'graphics' ? 'includegraphics' : flavour === 'tex' ? 'input' : flavour;
  const bad = flavour === 'label' || flavour === 'citation' ? NOT_IN_KEY : NOT_IN_PATH;
  for (const item of items) {
    if (out.length >= MAX_ITEMS) break;
    if (typeof item?.label !== 'string') continue;
    const raw = item.label.replace(HIDDEN, '');
    const key = flavour === 'label' || flavour === 'citation' ? raw : filePath(command, raw);
    if (key === '' || bad.test(key) || Array.from(key).length > MAX_KEY_LENGTH) continue;
    const detail = plain(item.detail, MAX_DETAIL_LENGTH);
    const info = plain(item.info, MAX_INFO_LENGTH);
    const label = flavour === 'citation' && (detail || info) ? `${key} ${detail} ${info}`.trimEnd() : key;
    const completion: Completion = {
      label,
      apply: applyKey(key, bad),
      type: TYPES[flavour],
      ...(label === key ? {} : { displayLabel: key }),
      ...(detail ? { detail } : {}),
      ...(info ? { info } : {}),
    };
    if (label !== key) shownLength.set(completion, key.length);
    out.push(completion);
  }
  return out;
}

const built = new WeakMap<readonly CompletionItem[], Map<Flavour, Completion[]>>();

function completionsFor(items: readonly CompletionItem[], flavour: Flavour): Completion[] {
  if (!Array.isArray(items)) return [];
  let byFlavour = built.get(items);
  if (!byFlavour) {
    byFlavour = new Map();
    built.set(items, byFlavour);
  }
  let list = byFlavour.get(flavour);
  if (!list) {
    list = toCompletions(items, flavour);
    byFlavour.set(flavour, list);
  }
  return list;
}

function itemsOf(source: CompletionSource, context: ArgumentContext): readonly CompletionItem[] {
  try {
    if (context.kind === 'label') return source.labels();
    if (context.kind === 'citation') return source.citations();
    return source.files(context.kind);
  } catch {
    return [];
  }
}

function matchOnKey(completion: Completion, matched?: readonly number[]): readonly number[] {
  const length = shownLength.get(completion);
  if (length === undefined || !matched) return matched ?? [];
  const out: number[] = [];
  for (let i = 0; i + 1 < matched.length; i += 2) {
    const from = matched[i] ?? 0;
    const to = Math.min(matched[i + 1] ?? 0, length);
    if (from < to) out.push(from, to);
  }
  return out;
}

export const completionSourceFacet = Facet.define<CompletionSource | undefined, CompletionSource | undefined>({
  combine: (values) => values.find((v) => v !== undefined),
});

export function completionSourceExtension(source: CompletionSource | undefined): Extension {
  return source ? completionSourceFacet.of(source) : [];
}

export const argumentCompletion: CodeMirrorCompletionSource = (context: CompletionContext): CompletionResult | null => {
  if (context.state.readOnly) return null;
  const source = context.state.facet(completionSourceFacet);
  if (!source) return null;
  const argument = argumentAt(context.state, context.pos);
  if (!argument) return null;
  const options = completionsFor(itemsOf(source, argument), flavourOf(argument));
  const bad = notIn(argument.kind);
  return {
    from: argument.from,
    options,
    validFor: (text) => !bad.test(text),
    getMatch: matchOnKey,
  };
};

const OPENS_A_LIST = new RegExp(`^\\\\(${[...COMMANDS.keys()].join('|')})\\*?$`);

function opensItsList(option: Completion): Completion {
  const apply = option.apply;
  if (typeof apply !== 'function' || !OPENS_A_LIST.test(option.label)) return option;
  return {
    ...option,
    apply: (view, completion, from, to) => {
      apply(view, completion, from, to);
      const state = view.state;
      if (state.facet(whileTyping) && state.facet(completionSourceFacet) && argumentAt(state, state.selection.main.head)) startCompletion(view);
    },
  };
}

const commandCompletion: CodeMirrorCompletionSource = (() => {
  const latex = latexCompletionSource(true);
  return (context: CompletionContext) => {
    if (context.state.readOnly) return null;
    const result = latex(context);
    if (!result || result instanceof Promise) return result;
    return { ...result, options: result.options.map(opensItsList) };
  };
})();

const whileTyping = Facet.define<boolean, boolean>({ combine: (values) => values.every(Boolean) });

export function completionExtension(completeWhileTyping: boolean): Extension {
  return [
    whileTyping.of(completeWhileTyping),
    autocompletion({
      override: [argumentCompletion, commandCompletion],
      activateOnTyping: completeWhileTyping,
      activateOnTypingDelay: 20,
      icons: true,
    }),
  ];
}
