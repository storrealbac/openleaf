import { MAX_SPELL_WORD_LENGTH, spellWords, type SpellWord } from '@core/domain';
import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, Facet, StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, type Command, type DecorationSet, type PluginValue, type ViewUpdate } from '@codemirror/view';
import { HIDDEN } from './remote-cursors';

/*
 * The spell check in the editor (M4f): which words are checked when, the marks, the keys, and
 * what the menu on a misspelling needs. The words come from spellWords (@core/domain), the
 * answers from a SpellingSource (the session's spelling, a Hunspell worker behind it). Nothing
 * here is written into the document; marks are local and never sync.
 *
 * When words are found and sent (see also the counters in spellingStats):
 * - Opening a file (or the text a binding brings into an empty editor), a new source and the
 *   editor being shown after it was hidden: a pass at once.
 * - Any change of the text, the user's or a collaborator's: a pass after SPELL_PAUSE_MS without
 *   changes. Each change restarts the wait, so nothing runs while someone keeps typing.
 * - A pass: spellWords over the whole text, once (when the browser is idle, never inside a
 *   keystroke); the marks of every word whose answer is already known are drawn at once; the
 *   words on the visible lines whose answer is not known and not already asked are sent to
 *   `check`, in one call.
 * - Scrolling (the viewport changes) with no pass waiting: the newly visible words are taken
 *   from the last pass, moved through the edits made since, and sent the same way. spellWords
 *   is not run again.
 * - A new `key` (another language, a learned word, spell check switched): every answer is
 *   forgotten, every mark goes at once, and the visible words are sent again at once.
 * - A hidden editor (an ancestor with display: none, as the app hides the files whose tab is not
 *   shown) has no visible lines: it finds and sends nothing, and checks when it is shown again.
 *
 * Answers are remembered per source, per key and per word, and shared by every editor given the
 * same source: a word answered once is never sent again for that key, wherever it appears.
 *
 * An answer and the text: an answer is about a word, not a place. When it arrives the marks are
 * drawn from the words of the last pass moved through every change made since (here or by a
 * collaborator); a word that an edit touched since the pass is not marked from it (its new form
 * is checked after the pause). A mark already drawn moves with the text, and goes at once when
 * its word is edited (typing inside it, or a letter typed against either end); it comes back
 * after the pause if the word is still wrong. The word being typed is therefore not marked
 * until the pause passes, wherever the cursor is then.
 */

export interface SpellingSource {
  /** Changes when every result is void: another language, a learned word, on or off. */
  readonly key: string;
  /** True: spelled right. Same order as given. */
  check(words: readonly string[]): Promise<readonly boolean[]>;
  /** Best first; the editor shows at most MAX_SUGGESTIONS. */
  suggest(word: string): Promise<readonly string[]>;
  /** Absent: "Add to my words" is not offered. */
  learn?(word: string): void;
}

/** The pause in the edits after which the words are found and checked. */
export const SPELL_PAUSE_MS = 1000;
/** The menu shows at most this many suggestions. */
export const MAX_SUGGESTIONS = 8;
/** A word from the file is shown (in the menu and in what is announced) cut to this many code points. */
export const MAX_SHOWN_WORD_LENGTH = 60;
/** Answers remembered per source and key; past this the memory starts again (a book has fewer distinct words). */
const MAX_REMEMBERED = 50_000;

/**
 * The keys (besides the context menu key and Shift-F10, which open the menu on a misspelling
 * and are left to the browser elsewhere). None is bound by CodeMirror's keymaps the editor
 * installs, the app's window shortcuts (Mod-s, Mod-Enter, Mod-k, Mod-Shift-p, Mod-Alt-Enter),
 * the review keys (Mod-Alt-n, -p, -o, -m), Vim (normal and insert mode) or Emacs: measured by
 * test/spelling-keys.test.tsx. Mod-. is the "quick fix" key of VS Code.
 */
export const spellingKeys = { menu: 'Mod-.', next: 'Mod-Alt-.', previous: 'Mod-Alt-,' } as const;
/** The keys that open the browser's context menu: on a misspelling they open ours instead. */
const CONTEXT_MENU_KEYS = ['ContextMenu', 'Shift-F10'] as const;

/**
 * For tests: how many times the words were found (spellWords runs), how long the last and the
 * longest of those took, and how long the last whole pass took (finding, drawing the known
 * marks, picking the visible words to send), in milliseconds.
 */
export const spellingStats = { finds: 0, lastFindMs: 0, longestFindMs: 0, lastPassMs: 0 };

/** A misspelling: where it is now, and the word as spellWords gives it (’ made '). */
export interface SpellingTarget { from: number; to: number; word: string }
/** Where the menu opens: a rectangle in the viewport (the pointer, or the word). */
export interface SpellingAnchor { left: number; top: number; right: number; bottom: number }
export interface SpellingMenuRequest { target: SpellingTarget; anchor: SpellingAnchor }

/** What the keys say, in the UI language. */
export interface SpellingTexts {
  reached(word: string, index: number, total: number): string;
  /** No misspelling among the words checked so far. */
  noneFound: string;
  /** The menu key was pressed where there is no misspelling. */
  noneHere: string;
}

export interface SpellingConfig {
  source: SpellingSource;
  /** Read when a text is needed, so a language change reconfigures nothing. */
  texts(): SpellingTexts;
  /** Opens the menu (drawn by the component); the target is also kept in the state, moved with the text. */
  openMenu(view: EditorView, request: SpellingMenuRequest): void;
}

const configFacet = Facet.define<SpellingConfig, SpellingConfig | null>({ combine: (values) => values.at(-1) ?? null });

// ---------------------------------------------------------------------------------------
// The answers, shared by the editors of one source.

type AnswersEvent = { kind: 'answered' } | { kind: 'learned'; word: string } | { kind: 'void' };
interface Answers {
  readonly key: string;
  readonly known: Map<string, boolean>;
  /** Asked and not answered yet: not asked again meanwhile. */
  readonly pending: Set<string>;
  readonly listeners: Set<(event: AnswersEvent) => void>;
}

const answersBySource = new WeakMap<SpellingSource, Answers>();

function readKey(source: SpellingSource): string {
  try {
    return String(source.key);
  } catch {
    return '';
  }
}

/** The answers for the source's key now; a new key voids the old ones (and tells their editors). */
function answersFor(source: SpellingSource): Answers {
  const key = readKey(source);
  const old = answersBySource.get(source);
  if (old && old.key === key) return old;
  const fresh: Answers = { key, known: new Map(), pending: new Set(), listeners: new Set() };
  answersBySource.set(source, fresh);
  if (old) for (const listener of [...old.listeners]) listener({ kind: 'void' });
  return fresh;
}

function remember(answers: Answers, word: string, right: boolean): void {
  if (answers.known.size >= MAX_REMEMBERED) answers.known.clear();
  answers.known.set(word, right);
}

// ---------------------------------------------------------------------------------------
// The marks.

const setMarks = StateEffect.define<{ key: string; ranges: readonly Range<Decoration>[]; replace: boolean }>();
const dropWord = StateEffect.define<string>();
/** Makes the field and the plugin read the source's key again (dispatched when the prop's key changes). */
export const spellingKeyCheck = StateEffect.define<null>();

interface MarksState { marks: DecorationSet; source: SpellingSource | null; key: string }

function markFor(from: number, to: number, word: string): Range<Decoration> {
  return Decoration.mark({ class: 'cm-spellingError', word }).range(from, to);
}

const SPACE = /\s/;

/** Drops the marks an edit touched: inside them, or against either end with anything but white space. */
function withoutEdited(marks: DecorationSet, tr: Transaction): DecorationSet {
  const edits: { from: number; to: number; deleted: boolean; first: string; last: string }[] = [];
  let lo = Infinity;
  let hi = -Infinity;
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const text = inserted.length > 0 ? inserted.sliceString(0) : '';
    edits.push({ from: fromB, to: toB, deleted: toA > fromA, first: text.slice(0, 1), last: text.slice(-1) });
    lo = Math.min(lo, fromB);
    hi = Math.max(hi, toB);
  });
  if (edits.length === 0) return marks;
  const edited = (from: number, to: number) =>
    edits.some((e) => {
      if (e.from < to && e.to > from) return true;
      if (e.from > to || e.to < from) return false;
      if (e.deleted) return true;
      // Text put against the end, or against the start, of the word.
      if (e.from === to && e.first !== '' && !SPACE.test(e.first)) return true;
      if (e.to === from && e.last !== '' && !SPACE.test(e.last)) return true;
      return false;
    });
  return marks.update({ filter: (from, to) => !edited(from, to), filterFrom: lo, filterTo: hi });
}

const marksField = StateField.define<MarksState>({
  create(state) {
    const source = state.facet(configFacet)?.source ?? null;
    return { marks: Decoration.none, source, key: source ? readKey(source) : '' };
  },
  update(value, tr) {
    const source = tr.state.facet(configFacet)?.source ?? null;
    const key = source ? readKey(source) : '';
    let marks = value.marks;
    // Another source or another key: every mark is void, at once.
    if (source !== value.source || key !== value.key) marks = Decoration.none;
    else if (tr.docChanged && marks.size > 0) marks = withoutEdited(marks.map(tr.changes), tr);
    for (const e of tr.effects) {
      if (e.is(setMarks)) {
        if (e.value.key !== key) continue;
        marks = e.value.replace ? Decoration.set(e.value.ranges, true) : marks.update({ add: e.value.ranges, sort: true });
      } else if (e.is(dropWord)) {
        const word = e.value;
        marks = marks.update({ filter: (_from, _to, d) => (d.spec as { word?: string }).word !== word });
      }
    }
    if (marks === value.marks && source === value.source && key === value.key) return value;
    return { marks, source, key };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.marks),
});

/** The misspellings drawn now, in document order. */
export function misspellings(state: EditorState): SpellingTarget[] {
  const out: SpellingTarget[] = [];
  const marks = state.field(marksField, false)?.marks;
  marks?.between(0, state.doc.length, (from, to, d) => {
    out.push({ from, to, word: String((d.spec as { word?: string }).word ?? '') });
  });
  return out;
}

/** The misspelling at `pos` (its ends included), if one is drawn there. */
export function misspellingAt(state: EditorState, pos: number): SpellingTarget | null {
  let found: SpellingTarget | null = null;
  state.field(marksField, false)?.marks.between(pos, pos, (from, to, d) => {
    if (from <= pos && pos <= to) {
      found = { from, to, word: String((d.spec as { word?: string }).word ?? '') };
      return false;
    }
    return undefined;
  });
  return found;
}

const hasMark = (marks: DecorationSet, from: number, to: number): boolean => {
  let found = false;
  marks.between(from, to, (f, t) => {
    if (f === from && t === to) {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
};

// ---------------------------------------------------------------------------------------
// The menu's target: the word the menu was opened on, moved with the text, gone when edited.

const setTarget = StateEffect.define<SpellingTarget | null>();

const targetField = StateField.define<SpellingTarget | null>({
  create: () => null,
  update(value, tr) {
    let target = value;
    if (target && tr.docChanged) {
      target = tr.changes.touchesRange(target.from, target.to)
        ? null
        : { from: tr.changes.mapPos(target.from, 1), to: tr.changes.mapPos(target.to, -1), word: target.word };
    }
    for (const e of tr.effects) if (e.is(setTarget)) target = e.value;
    return target;
  },
});

/** The word as spellWords gives it: typographic apostrophes made plain. */
const asWord = (text: string) => text.replace(/’/g, "'");

/**
 * Replaces the menu's word with `replacement`, as the user's edit: one undo step of its own
 * (isolateHistory, as EditApi.insert), the user event `input.replace` (the user's input, so a
 * binding records it, as one tracked replacement while track changes is on; not typing, so no
 * completion list opens), the cursor after the new word. Nothing when the word was edited since
 * the menu opened, or in a read-only editor. Does not move the focus.
 */
export function replaceMisspelling(view: EditorView, replacement: string): boolean {
  const target = view.state.field(targetField, false);
  if (!target || view.state.readOnly || replacement === '') return false;
  if (asWord(view.state.sliceDoc(target.from, target.to)) !== target.word) return false;
  view.dispatch({
    changes: { from: target.from, to: target.to, insert: replacement },
    selection: { anchor: target.from + replacement.length },
    userEvent: 'input.replace',
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    effects: setTarget.of(null),
  });
  return true;
}

/**
 * After "Add to my words": the word is right from now on for this key, and its marks go at once
 * in every editor of the source (the source's new key then voids every answer anyway).
 */
export function forgetMisspelling(view: EditorView, word: string): void {
  const config = view.state.facet(configFacet);
  if (!config) return;
  const answers = answersBySource.get(config.source);
  if (answers && answers.key === readKey(config.source)) {
    remember(answers, word, true);
    for (const listener of [...answers.listeners]) listener({ kind: 'learned', word });
  }
  view.dispatch({ effects: [dropWord.of(word), setTarget.of(null)] });
}

// ---------------------------------------------------------------------------------------
// Finding and sending.

function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout: 200 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 0);
  return () => clearTimeout(id);
}

/** The index of the first word that ends after `pos` (words are in order and do not overlap). */
function firstEndingAfter(words: readonly SpellWord[], pos: number): number {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((words[mid]?.to ?? 0) <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

class SpellingView implements PluginValue {
  config: SpellingConfig | null;
  answers: Answers | null = null;
  /** The words of the last pass, in the text as it was then, and the changes made since. */
  words: SpellWord[] | null = null;
  since: ChangeSet;
  /** A pass has run over a text that was not empty: later changes wait for the pause. */
  checkedText = false;
  /** A pass came due while the editor was hidden: run it when shown. */
  passWanted = false;
  destroyed = false;
  passTimer: ReturnType<typeof setTimeout> | null = null;
  cancelIdle: (() => void) | null = null;
  visibleTimer: ReturnType<typeof setTimeout> | null = null;
  readonly observer: ResizeObserver;
  readonly listener = (event: AnswersEvent) => this.onAnswers(event);

  constructor(readonly view: EditorView) {
    this.config = view.state.facet(configFacet);
    this.since = ChangeSet.empty(view.state.doc.length);
    this.subscribe();
    this.observer = new ResizeObserver(() => this.onResize());
    this.observer.observe(view.dom);
    this.schedulePass(0);
  }

  subscribe(): void {
    this.answers?.listeners.delete(this.listener);
    this.answers = this.config ? answersFor(this.config.source) : null;
    this.answers?.listeners.add(this.listener);
  }

  update(u: ViewUpdate): void {
    if (u.docChanged) this.since = this.since.compose(u.changes);
    const config = u.state.facet(configFacet);
    const sourceChanged = config?.source !== this.config?.source;
    this.config = config;
    const voided = sourceChanged || (config !== null && this.answers !== null && readKey(config.source) !== this.answers.key);
    // Forget every answer (the field has dropped every mark).
    if (voided) this.subscribe();
    if (u.docChanged) this.schedulePass(this.checkedText ? SPELL_PAUSE_MS : 0);
    // Check again at once.
    else if (voided) this.afterVoid();
    else if (u.viewportChanged) this.scheduleVisible(30);
  }

  afterVoid(): void {
    if (this.words && !this.passDue()) this.scheduleVisible(0);
    else if (!this.passDue()) this.schedulePass(0);
  }

  onAnswers(event: AnswersEvent): void {
    if (this.destroyed) return;
    if (event.kind === 'void') {
      this.subscribe();
      this.afterVoid();
    } else if (event.kind === 'learned') {
      queueMicrotask(() => {
        if (!this.destroyed) this.view.dispatch({ effects: dropWord.of(event.word) });
      });
    } else {
      this.scheduleVisible(0);
    }
  }

  onResize(): void {
    if (this.destroyed || this.hidden()) return;
    if (this.passWanted) this.schedulePass(0);
    else this.scheduleVisible(0);
  }

  hidden(): boolean {
    return !this.view.dom.isConnected || this.view.scrollDOM.clientHeight === 0;
  }

  passDue(): boolean {
    return this.passTimer !== null || this.cancelIdle !== null;
  }

  cancelPass(): void {
    if (this.passTimer !== null) clearTimeout(this.passTimer);
    this.passTimer = null;
    this.cancelIdle?.();
    this.cancelIdle = null;
  }

  schedulePass(delay: number): void {
    this.cancelPass();
    this.passTimer = setTimeout(() => {
      this.passTimer = null;
      // Off the keystroke path: after the pause, when the browser has nothing else to do.
      this.cancelIdle = whenIdle(() => {
        this.cancelIdle = null;
        this.pass();
      });
    }, delay);
  }

  scheduleVisible(delay: number): void {
    if (this.visibleTimer !== null) return;
    this.visibleTimer = setTimeout(() => {
      this.visibleTimer = null;
      // While a pass is coming (someone is typing) known answers are drawn, nothing is sent:
      // the pass sends what is unknown then.
      this.checkVisible(!this.passDue());
    }, delay);
  }

  pass(): void {
    if (this.destroyed || !this.config) return;
    if (this.hidden()) {
      this.passWanted = true;
      return;
    }
    if (this.view.compositionStarted) {
      this.schedulePass(30);
      return;
    }
    this.passWanted = false;
    const doc = this.view.state.doc;
    const started = performance.now();
    this.words = spellWords(doc.toString());
    const took = performance.now() - started;
    spellingStats.finds++;
    spellingStats.lastFindMs = took;
    spellingStats.longestFindMs = Math.max(spellingStats.longestFindMs, took);
    this.since = ChangeSet.empty(doc.length);
    if (doc.length > 0) this.checkedText = true;
    this.drawKnown();
    this.checkVisible(true);
    spellingStats.lastPassMs = performance.now() - started;
  }

  /** After a pass: the marks of every word in the file whose answer is known. */
  drawKnown(): void {
    const answers = this.answers;
    if (!answers || !this.words) return;
    const ranges: Range<Decoration>[] = [];
    for (const w of this.words) if (answers.known.get(w.word) === false) ranges.push(markFor(w.from, w.to, w.word));
    this.view.dispatch({ effects: setMarks.of({ key: answers.key, ranges, replace: true }) });
  }

  /** A word of the last pass where it is now, or null when an edit since touched it. */
  current(w: SpellWord): SpellWord | null {
    if (this.since.empty) return w;
    if (this.since.touchesRange(w.from, w.to)) return null;
    return { from: this.since.mapPos(w.from, 1), to: this.since.mapPos(w.to, -1), word: w.word };
  }

  visibleWords(): SpellWord[] {
    const words = this.words ?? [];
    const back: ChangeDesc | null = this.since.empty ? null : this.since.invertedDesc;
    const out: SpellWord[] = [];
    for (const r of this.view.visibleRanges) {
      const from = back ? back.mapPos(r.from, -1) : r.from;
      const to = back ? back.mapPos(r.to, 1) : r.to;
      for (let i = firstEndingAfter(words, from); i < words.length; i++) {
        const w = words[i];
        if (!w || w.from >= to) break;
        const now = this.current(w);
        if (now) out.push(now);
      }
    }
    return out;
  }

  /** Draws the known misspellings on the visible lines and, with `send`, sends their unknown words in one call. */
  checkVisible(send: boolean): void {
    const answers = this.answers;
    const config = this.config;
    if (this.destroyed || !answers || !config || !this.words || this.hidden()) return;
    if (this.view.compositionStarted) {
      this.scheduleVisible(30);
      return;
    }
    const field = this.view.state.field(marksField, false);
    if (!field) return;
    const add: Range<Decoration>[] = [];
    const unknown = new Set<string>();
    for (const w of this.visibleWords()) {
      const answer = answers.known.get(w.word);
      if (answer === false) {
        if (!hasMark(field.marks, w.from, w.to)) add.push(markFor(w.from, w.to, w.word));
      } else if (answer === undefined && !answers.pending.has(w.word)) unknown.add(w.word);
    }
    if (add.length > 0) this.view.dispatch({ effects: setMarks.of({ key: answers.key, ranges: add, replace: false }) });
    if (send && unknown.size > 0) this.request(config.source, answers, [...unknown]);
  }

  request(source: SpellingSource, answers: Answers, words: string[]): void {
    for (const w of words) answers.pending.add(w);
    const settle = () => {
      for (const w of words) answers.pending.delete(w);
    };
    let asked: Promise<readonly boolean[]>;
    try {
      asked = Promise.resolve(source.check(words));
    } catch (error) {
      asked = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    asked.then(
      (results) => {
        settle();
        // Destroyed, the prop removed, or another key since the question: nothing.
        if (this.destroyed || this.config?.source !== source || answersBySource.get(source) !== answers) return;
        if (!Array.isArray(results)) return;
        words.forEach((w, i) => {
          const right: unknown = results[i];
          if (typeof right === 'boolean') remember(answers, w, right);
        });
        for (const listener of [...answers.listeners]) listener({ kind: 'answered' });
      },
      // A failed check marks nothing; the words are asked again at the next pass or scroll.
      settle,
    );
  }

  destroy(): void {
    this.destroyed = true;
    this.cancelPass();
    if (this.visibleTimer !== null) clearTimeout(this.visibleTimer);
    this.visibleTimer = null;
    this.observer.disconnect();
    this.answers?.listeners.delete(this.listener);
  }
}

const spellingPlugin = ViewPlugin.fromClass(SpellingView);

// ---------------------------------------------------------------------------------------
// Keys and the pointer.

function announce(view: EditorView, text: string): void {
  view.dispatch({ effects: EditorView.announce.of(text) });
}

/** A word for display: hidden characters dropped, cut to MAX_SHOWN_WORD_LENGTH code points. */
export function shownWord(word: string): string {
  const points = Array.from(word.replace(HIDDEN, ''));
  return points.length > MAX_SHOWN_WORD_LENGTH ? `${points.slice(0, MAX_SHOWN_WORD_LENGTH).join('')}…` : points.join('');
}

function step(direction: 1 | -1): Command {
  return (view) => {
    const config = view.state.facet(configFacet);
    if (!config) return false;
    const list = misspellings(view.state);
    if (list.length === 0) {
      announce(view, config.texts().noneFound);
      return true;
    }
    const head = view.state.selection.main.head;
    let index = direction > 0 ? list.findIndex((m) => m.from > head) : list.findLastIndex((m) => m.from < head);
    if (index < 0) index = direction > 0 ? 0 : list.length - 1;
    const m = list[index];
    if (!m) return true;
    view.dispatch({
      selection: { anchor: m.from },
      scrollIntoView: true,
      effects: EditorView.announce.of(config.texts().reached(shownWord(m.word), index + 1, list.length)),
    });
    return true;
  };
}

/** Goes to the next misspelling after the cursor, wrapping round, among the words checked so far, and says which. */
export const nextMisspelling: Command = step(1);
/** Goes to the misspelling before the cursor, wrapping round. */
export const previousMisspelling: Command = step(-1);

function wordAnchor(view: EditorView, target: SpellingTarget): SpellingAnchor {
  const start = view.coordsAtPos(target.from, 1);
  const end = view.coordsAtPos(target.to, -1);
  if (!start) {
    const box = view.contentDOM.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.left, bottom: box.top };
  }
  const sameLine = end !== null && Math.abs(end.top - start.top) < 1;
  return { left: start.left, top: start.top, right: sameLine ? end.right : start.right, bottom: start.bottom };
}

function openMenu(view: EditorView, target: SpellingTarget, anchor: SpellingAnchor): void {
  const config = view.state.facet(configFacet);
  if (!config) return;
  view.dispatch({ effects: setTarget.of(target) });
  config.openMenu(view, { target, anchor });
}

/** Opens the menu on the misspelling at the cursor. False when there is none. */
export const openMenuAtCursor: Command = (view) => {
  const target = misspellingAt(view.state, view.state.selection.main.head);
  if (!target) return false;
  openMenu(view, target, wordAnchor(view, target));
  return true;
};

/** The last context menu key pressed in a view, and whether it opened our menu (its contextmenu event follows). */
const menuKeys = new WeakMap<EditorView, { at: number; opened: boolean }>();
/** The kind of pointer that last pressed in a view: a touch's long press is left to the browser. */
const pointerTypes = new WeakMap<EditorView, string>();

function menuKey(view: EditorView): boolean {
  const opened = openMenuAtCursor(view);
  menuKeys.set(view, { at: performance.now(), opened });
  return opened;
}

/** The misspelling under a pointer event, and the place in the text it pressed. */
function hit(view: EditorView, event: MouseEvent): { target: SpellingTarget; pos: number } | null {
  if (!(event.target instanceof Element)) return null;
  const mark = event.target.closest('.cm-spellingError');
  if (!mark || !view.contentDOM.contains(mark)) return null;
  const start = view.posAtDOM(mark, 0);
  const target = misspellingAt(view.state, start);
  if (!target) return null;
  const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
  const pos = at === null ? start : Math.min(Math.max(at, target.from), target.to);
  return { target, pos };
}

/** A right press on a misspelling: a selection that holds the place stays; otherwise the cursor goes there. */
function placeForMenu(view: EditorView, pos: number): void {
  const main = view.state.selection.main;
  if (!main.empty && main.from <= pos && pos <= main.to) return;
  if (main.empty && main.head === pos) return;
  view.dispatch({ selection: { anchor: pos } });
}

const pointer = EditorView.domEventHandlers({
  pointerdown(event, view) {
    pointerTypes.set(view, event.pointerType);
    return false;
  },
  mousedown(event, view) {
    if (event.button !== 2 || pointerTypes.get(view) === 'touch') return false;
    const found = hit(view, event);
    if (!found) return false;
    // The browser would move the selection (or select the word, on macOS): the rule above instead.
    event.preventDefault();
    placeForMenu(view, found.pos);
    view.focus();
    return true;
  },
  contextmenu(event, view) {
    const key = menuKeys.get(view);
    if (key && performance.now() - key.at < 1000) {
      menuKeys.delete(view);
      if (!key.opened) return false;
      event.preventDefault();
      return true;
    }
    // A long press on a touch screen: the browser's own selection handles and menu.
    if (pointerTypes.get(view) === 'touch') return false;
    const found = hit(view, event);
    if (!found) return false;
    event.preventDefault();
    placeForMenu(view, found.pos);
    openMenu(view, found.target, { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY });
    return true;
  },
});

const keys = keymap.of([
  {
    key: spellingKeys.menu,
    run: (view) => {
      if (openMenuAtCursor(view)) return true;
      const config = view.state.facet(configFacet);
      if (config) announce(view, config.texts().noneHere);
      return true;
    },
    preventDefault: true,
  },
  ...CONTEXT_MENU_KEYS.map((key) => ({ key, run: menuKey })),
  { key: spellingKeys.next, run: nextMisspelling, preventDefault: true },
  { key: spellingKeys.previous, run: previousMisspelling, preventDefault: true },
]);

// ---------------------------------------------------------------------------------------

/**
 * The underline's colour: red-700 on light, red-400 on dark, each above 3:1 on the page, the
 * cursor's line band, a selection and a comment's fill (test/editor-colours.test.ts). The line
 * is wavy, which no other mark of the editor is: it is not told by colour alone.
 */
export const spellingColours = { light: '#b91c1c', dark: '#f87171' } as const;

const theme = EditorView.baseTheme({
  '.cm-spellingError': {
    textDecorationLine: 'underline',
    textDecorationStyle: 'wavy',
    textDecorationThickness: '1.5px',
    textDecorationSkipInk: 'none',
    // Close under the letters. A tracked insertion's solid line (0.3em down) and a comment's
    // dotted border sit lower: the wave touches them but all stay visible (story
    // SpellingWithReviewMarks). A 1px wave would clear them but reads too faint.
    textUnderlineOffset: '1px',
  },
  '&light .cm-spellingError': { textDecorationColor: spellingColours.light },
  '&dark .cm-spellingError': { textDecorationColor: spellingColours.dark },
});

/**
 * The spell check for the editor's spelling compartment. Nothing without a config (no source,
 * or a read-only editor). The plugin and the fields are module constants, so a new config for
 * the same source (a re-render) keeps every answer, mark and timer.
 */
export function spellingExtension(config: SpellingConfig | null): Extension {
  if (!config) return [];
  return [configFacet.of(config), marksField, targetField, spellingPlugin, pointer, keys, theme];
}

/**
 * Suggestions as the menu shows them: strings only, hidden characters dropped, trimmed, none
 * empty or longer than a word can be (MAX_SPELL_WORD_LENGTH), no repeats, at most MAX_SUGGESTIONS.
 */
export function cleanSuggestions(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list as unknown[]) {
    if (typeof item !== 'string') continue;
    const s = item.replace(HIDDEN, '').trim();
    if (s === '' || s.length > MAX_SPELL_WORD_LENGTH || out.includes(s)) continue;
    out.push(s);
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}
