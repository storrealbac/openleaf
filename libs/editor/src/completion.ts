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

/*
 * Completion of \ref labels, \cite keys and file paths, from a CompletionSource the app gives
 * (its project index), beside codemirror-lang-latex's completion of commands and environments.
 *
 * Where a list opens (argumentAt): inside the braces of one of the commands below, with the
 * optional arguments TeX allows before them (`\cite[see][p.~3]{`), white space or one line
 * break between the parts, the starred forms, and for biblatex's multicite commands
 * (`\textcites(pre)(post)[a][b]{k1}[c]{`) the earlier groups. Never in a comment, never inside
 * a group or after a command within the braces. The key under the cursor is what a choice
 * replaces: for the commands that take a list (`\cite{a,b,|}`, `\cref`, `\bibliography`), only
 * the item between two commas. Closing the brace or leaving the argument closes the list.
 *
 * Docs: https://codemirror.net/docs/ref/#autocomplete (CompletionResult.validFor, filter,
 * getMatch, Completion.displayLabel, autocompletion's override and activateOnCompletion).
 *
 * Speed: the source is read once when a list opens. Its items become CodeMirror completions
 * once per array the source returns (kept in a WeakMap while that array lives), and CodeMirror
 * filters them itself while `validFor` holds, so a keystroke inside the argument rebuilds
 * nothing and calls nothing of the source.
 */

/** One item of a list. `label` is what is inserted. */
export interface CompletionItem { label: string; detail?: string; info?: string }
/**
 * What the editor completes from, read when a list opens (keep it cheap: from memory).
 * - labels(): `label` the key, `detail` its context (a heading or caption).
 * - citations(): `label` the key, `detail` the author, year and title in a short line,
 *   `info` anything longer (shown beside the selected item). Typing matches the key and the
 *   words of `detail` and `info`.
 * - files(kind): paths relative to the project root, as LaTeX wants them for that command.
 *   The editor makes sure of the extension anyway: none for \input, \include and \subfile
 *   (a `.tex` is removed), none for \bibliography (a `.bib` is removed), `.bib` for
 *   \addbibresource (added when missing); graphics paths are inserted as given, with their
 *   extension, which graphicx then uses as is, whatever the engine.
 */
export interface CompletionSource {
  labels(): readonly CompletionItem[];
  citations(): readonly CompletionItem[];
  files(kind: 'graphics' | 'tex' | 'bib'): readonly CompletionItem[];
}

export type ArgumentKind = 'label' | 'citation' | 'graphics' | 'tex' | 'bib';

interface CommandSpec { kind: ArgumentKind; list: boolean; multicite?: boolean }

const LABEL_SINGLE = ['ref', 'eqref', 'pageref', 'autoref'];
const LABEL_LIST = ['cref', 'Cref'];
// natbib (texdoc natbib, "Basic commands" and "Extended commands") and biblatex (texdoc
// biblatex, section 3.9 "Citation Commands"); \citetext and \citename take no keys.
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

/** The argument the cursor is in: what to complete, and the range of the key a choice replaces. */
export interface ArgumentContext { kind: ArgumentKind; command: string; from: number; to: number }

/** How far back the opening of an argument is looked for. Longer arguments get no list. */
const LOOK_BACK = 1_000;
/** How far after the cursor the rest of the key is looked for. */
const LOOK_AHEAD = 200;

/** The characters that cannot be part of a key (label, citation key) or of a path. */
const NOT_IN_KEY = /[\s,{}%\\]/;
const NOT_IN_PATH = /[\n,{}%\\]/;
const notIn = (kind: ArgumentKind): RegExp => (kind === 'label' || kind === 'citation' ? NOT_IN_KEY : NOT_IN_PATH);

/** Whether the character at `i` is escaped by an odd run of backslashes before it. */
function escaped(text: string, i: number): boolean {
  let n = 0;
  for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) n++;
  return n % 2 === 1;
}

/** Whether `pos` is in a comment: an unescaped `%` before it on its line. */
function inComment(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  const text = state.doc.sliceString(Math.max(line.from, pos - 10 * LOOK_BACK), pos);
  for (let i = 0; i < text.length; i++) if (text[i] === '%' && !escaped(text, i)) return true;
  return false;
}

/** From `i` (exclusive) back over spaces and at most one line break: the index of the character before them, -1 for none. */
function skipSpace(text: string, i: number): number {
  let breaks = 0;
  let j = i - 1;
  while (j >= 0 && (text[j] === ' ' || text[j] === '\t' || text[j] === '\n' || text[j] === '\r')) {
    if (text[j] === '\n' && ++breaks > 1) return -1;
    j--;
  }
  return j;
}

/**
 * From the closing `close` at `i`, back to the `open` that matches it, over balanced braces
 * (and, for brackets and parentheses, nested ones); -1 when there is none or a blank line
 * comes first.
 */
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

/**
 * The argument of a completing command that the cursor at `pos` is in, or null. Tolerant and
 * bounded: it reads at most LOOK_BACK characters before the cursor and LOOK_AHEAD after.
 */
export function argumentAt(state: EditorState, pos: number): ArgumentContext | null {
  const start = Math.max(0, pos - LOOK_BACK);
  const text = state.doc.sliceString(start, pos);
  const end = text.length;
  // The opening brace of the group the cursor is in: no brace, backslash or comment between.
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
  // Back over the optional arguments, the earlier groups and the star, to the command's name.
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
  // The key: for a list, the item between the commas around the cursor.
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

// ---------------------------------------------------------------------------------------
// Turning the source's items into CodeMirror completions.

export const MAX_KEY_LENGTH = 200;
export const MAX_DETAIL_LENGTH = 120;
export const MAX_INFO_LENGTH = 500;
/** At most this many items of one kind are offered. */
export const MAX_ITEMS = 20_000;

/** Plain text for display: no control or direction characters, white space collapsed, cut to `max` code points. */
function plain(text: unknown, max: number): string {
  if (typeof text !== 'string') return '';
  const cleaned = text.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
  const points = Array.from(cleaned);
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : cleaned;
}

/** What a file item inserts for `command`. */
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

/** Where the shown key ends in a completion's label: the rest of the label is only matched. */
const shownLength = new WeakMap<Completion, number>();

/**
 * Inserts `key` in place of the key under the cursor: the typed part before it and the rest
 * after it, up to a comma, a brace or white space, so that `\cite{a,kn|uth,b}` keeps `a` and
 * `b`. Marked as the user's completion (`input.complete`), so a binding records it as typed.
 */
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
    // A citation is matched on its key and on the words of its author, year and title: the
    // label CodeMirror filters on holds them all, and the list shows only the key as label.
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

/** Completions per array the source returned, per flavour: rebuilt only when the source gives a new array. */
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

/** The highlighted part of a citation's shown key: CodeMirror's match, kept where it falls on the key. */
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

/** The app's source, or none: completion of labels, keys and files is off without one. */
export const completionSourceFacet = Facet.define<CompletionSource | undefined, CompletionSource | undefined>({
  combine: (values) => values.find((v) => v !== undefined),
});

/** For the editor's completion compartment. */
export function completionSourceExtension(source: CompletionSource | undefined): Extension {
  return source ? completionSourceFacet.of(source) : [];
}

/** Labels, citation keys and file paths, from the source in the state. */
export const argumentCompletion: CodeMirrorCompletionSource = (context: CompletionContext): CompletionResult | null => {
  if (context.state.readOnly) return null;
  const source = context.state.facet(completionSourceFacet);
  if (!source) return null;
  const argument = argumentAt(context.state, context.pos);
  if (!argument) return null;
  const options = completionsFor(itemsOf(source, argument), flavourOf(argument));
  const bad = notIn(argument.kind);
  // Filtered on the text before the cursor; the rest of the key goes when one is chosen (applyKey).
  return {
    from: argument.from,
    options,
    validFor: (text) => !bad.test(text),
    getMatch: matchOnKey,
  };
};

/** A command that takes a label, a key or a path, as codemirror-lang-latex labels it (`\cite`). */
const OPENS_A_LIST = new RegExp(`^\\\\(${[...COMMANDS.keys()].join('|')})\\*?$`);

/**
 * Choosing such a command from the list (which inserts `\cite{}` with the cursor inside)
 * opens the list of its argument at once, when the app gives a source. codemirror-lang-latex
 * inserts these through an `apply` function that marks nothing, so the autocompletion's
 * `activateOnCompletion` never sees them: the function is wrapped instead.
 */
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

/** The commands and environments of codemirror-lang-latex, not in a read-only editor. */
const commandCompletion: CodeMirrorCompletionSource = (() => {
  const latex = latexCompletionSource(true);
  return (context: CompletionContext) => {
    if (context.state.readOnly) return null;
    const result = latex(context);
    if (!result || result instanceof Promise) return result;
    return { ...result, options: result.options.map(opensItsList) };
  };
})();

/** Whether lists open by themselves as the user types (the `completeWhileTyping` prop). */
const whileTyping = Facet.define<boolean, boolean>({ combine: (values) => values.every(Boolean) });

/**
 * Autocompletion: commands and environments always, labels, keys and files when the state
 * has a source. Replaces codemirror-lang-latex's own autocompletion (installed with the same
 * settings) so that both sources share one list, which never shows both kinds at once: they
 * open in different places (after a backslash, inside an argument).
 *
 * With `completeWhileTyping` false no list opens by itself (neither on typing nor after a
 * command such as `\cite` is chosen); one opens on request (Ctrl-Space; M-/ in Emacs, where
 * C-Space sets the mark), with the same items, and typing filters it. For the editor's
 * completion compartment: CodeMirror's configuration cannot merge two values of
 * activateOnTyping, so the whole configuration is swapped (its state and plugin are kept).
 */
export function completionExtension(completeWhileTyping: boolean): Extension {
  return [
    whileTyping.of(completeWhileTyping),
    autocompletion({
      override: [argumentCompletion, commandCompletion],
      activateOnTyping: completeWhileTyping,
      // CodeMirror waits 100 ms after typing before it asks the sources, for slow ones. Both
      // sources here answer from memory in a few milliseconds, so the list opens sooner
      // (Review Focus: under 50 ms). Ctrl-Space keeps CodeMirror's fixed 50 ms.
      activateOnTypingDelay: 20,
      icons: true,
    }),
  ];
}
