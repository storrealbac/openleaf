import { MAX_DELETED_TEXT_LENGTH, type TextRange } from '@core/domain';
import { Facet, Prec, StateEffect, StateField, Transaction, type ChangeDesc, type EditorState, type Extension, type Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  showTooltip,
  ViewPlugin,
  WidgetType,
  type Command,
  type DecorationSet,
  type PluginValue,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view';
import { markLineColour, reviewColours } from './review-colours';
import { cleanColor, cleanName, HIDDEN } from './remote-cursors';
import { editorPalettes } from './theme';

/*
 * Review marks: comments and tracked changes drawn in the editor from a ReviewMarksSource,
 * the keyboard and pointer ways to reach them, and the control that starts a comment on the
 * selection. Nothing here changes the document.
 *
 * - A comment: a pale fill and a dotted line under the text. Where two or more comments
 *   cover the same text, a stronger fill.
 * - An insertion: a solid line under the text.
 * - A deletion: its removed text struck through, in a small widget at its position. The
 *   widget is not document text: the caret steps over it, it cannot be selected or copied,
 *   and it is hidden from assistive technology (the text is announced instead, see below).
 * - The active mark (the one selected in the panel): a ring and a blue fill.
 * The lines are in the author's colour, made readable (markLineColour); the kinds differ by
 * the line's style, never by colour alone.
 *
 * Keyboard (reviewKeys): next and previous mark, open the mark at the cursor, comment on the
 * selection. Reaching a mark moves the cursor to its start, tells the panel (selectMark), says
 * what it is through CodeMirror's live region ("Comment by Ada, 2 of 5") and shows a small
 * card above it with the same words and, for a deletion, its full text; the card goes as soon
 * as the cursor moves or the text changes. Moving the cursor by any other means announces
 * nothing, so typing inside a mark stays quiet.
 */

export interface ReviewMark {
  kind: 'comment' | 'insert' | 'delete';
  id: string;
  from: number; to: number;          // equal for a deletion
  text?: string;                     // a deletion's kept text
  author: string; color: string;
  active?: boolean;                  // the one selected in the panel
}
export interface ReviewMarksSource { marks(): readonly ReviewMark[]; onChange(listener: () => void): () => void }

/** An author's name is cut to this many code points where it is shown or read out. */
export const MAX_AUTHOR_LENGTH = 60;
/** A deletion's widget shows this many code points of its text, then an ellipsis. */
export const DELETION_PREVIEW_LENGTH = 40;
/** The card shown when a mark is reached holds this much of a deletion's text. */
export const REVEAL_TEXT_LENGTH = 2_000;
/** The announcement holds this much of a deletion's text. */
export const ANNOUNCE_TEXT_LENGTH = 200;
const MAX_ID_LENGTH = 200;

/**
 * The shortcuts. None is bound by CodeMirror's keymaps the editor installs (default, search,
 * lint, history, completion, close brackets) nor by the app (Mod-s, Mod-Enter, Mod-k,
 * Mod-Shift-p). Mod-Alt-m adds a comment in Google Docs too. On Windows, CodeMirror does not
 * read Ctrl+Alt as AltGr's characters, so these do not take a typed character away.
 */
export const reviewKeys = { next: 'Mod-Alt-n', previous: 'Mod-Alt-p', open: 'Mod-Alt-o', addComment: 'Mod-Alt-m' } as const;

/** What the marks say, in the UI language. */
export interface ReviewTexts {
  comment(author: string): string;
  insertion(author: string): string;
  deletion(author: string): string;
  removedText(text: string): string;
  /** A removed text of only white space, in words: "3 spaces", "a line break". */
  blank(spaces: number, lineBreaks: number): string;
  announce(mark: string, index: number, total: number): string;
  none: string;
  noneHere: string;
  addComment: string;
  shortened: string;
}

export interface ReviewOptions {
  texts: ReviewTexts;
  /** Marks come from a source: draw them and offer the keys to reach them. */
  source: ReviewMarksSource | undefined;
  /** Offer the add-comment control and shortcut (onAddComment given, editor editable). */
  commentable: boolean;
  /**
   * The text comes from a binding, after the view is created and possibly in steps: a read
   * with marks past the end of the text is for text that has not arrived yet, so none of it
   * is drawn until the text changes again (see reviewField). Without a binding the text is
   * there from the start, and a mark past its end is simply dropped.
   */
  textFromBinding: boolean;
  selectMark(id: string): void;
  addComment(range: TextRange): void;
}

const optionsFacet = Facet.define<Omit<ReviewOptions, 'source'>, Omit<ReviewOptions, 'source'> | null>({
  combine: (values) => values.at(-1) ?? null,
});

/** A mark as drawn: cleaned, and mapped through the edits made since the source was read. */
interface Mark {
  kind: ReviewMark['kind'];
  id: string;
  from: number;
  to: number;
  /** A deletion's removed text, cleaned (line breaks kept as `\n`); empty for the other kinds. */
  text: string;
  author: string;
  color: string;
  active: boolean;
}

const KINDS = new Set<string>(['comment', 'insert', 'delete']);

function cut(text: string, max: number): { text: string; cut: boolean } {
  const points = Array.from(text);
  return points.length > max ? { text: points.slice(0, max).join(''), cut: true } : { text, cut: false };
}

/** Text from another device, line breaks kept: hidden characters dropped, cut to the stored limit. */
function cleanDeletedText(text: unknown): string {
  const lines = String(text ?? '')
    .replace(/\t/g, ' ')
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(HIDDEN, ''));
  return cut(lines.join('\n'), MAX_DELETED_TEXT_LENGTH).text;
}

/** The marks that can be drawn in a text of `length`, cleaned, in document order (stable). */
export function cleanMarks(marks: readonly ReviewMark[], length: number): Mark[] {
  return readMarks(marks, length).marks;
}

/** cleanMarks, and whether a mark that is otherwise well formed ends past the end of the text. */
function readMarks(marks: readonly ReviewMark[], length: number): { marks: Mark[]; pastEnd: boolean } {
  const position = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  const valid = (n: unknown): n is number => position(n) && n <= length;
  const out: Mark[] = [];
  let pastEnd = false;
  for (const m of marks) {
    if (KINDS.has(m.kind) && position(m.from) && position(m.to) && (m.from > length || m.to > length)) pastEnd = true;
    if (!KINDS.has(m.kind) || !valid(m.from) || !valid(m.to)) continue;
    const deletion = m.kind === 'delete';
    if (!deletion && m.from >= m.to) continue;
    const text = deletion ? cleanDeletedText(m.text) : '';
    if (deletion && text === '') continue;
    out.push({
      kind: m.kind,
      id: cut(String(m.id), MAX_ID_LENGTH).text,
      from: m.from,
      to: deletion ? m.from : m.to,
      text,
      author: cleanName(String(m.author), MAX_AUTHOR_LENGTH),
      color: cleanColor(String(m.color)),
      active: m.active === true,
    });
  }
  return { marks: out.sort((a, b) => a.from - b.from), pastEnd };
}

/** The change deletes all of a non-empty text (a binding loading another file, select all and type). */
function replacesAll(tr: Transaction): boolean {
  const length = tr.startState.doc.length;
  if (length === 0) return false;
  let all = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (fromA === 0 && toA === length) all = true;
  });
  return all;
}

function mapMark(m: Mark, changes: ChangeDesc): Mark {
  if (m.kind === 'delete') {
    const at = changes.mapPos(m.from, -1);
    return { ...m, from: at, to: at };
  }
  const from = changes.mapPos(m.from, 1);
  const to = Math.max(from, changes.mapPos(m.to, -1));
  return { ...m, from, to };
}

const drawable = (m: Mark) => m.kind === 'delete' || m.from < m.to;

const NO_MARKS: readonly Mark[] = [];

/**
 * The marks drawn now (positions in the current text), for the visual mode, which shows as
 * source any construct that would hide one. The same array while the marks do not change.
 */
export function reviewRangesOf(state: EditorState): readonly { kind: ReviewMark['kind']; from: number; to: number }[] {
  return state.field(reviewField, false)?.marks ?? NO_MARKS;
}

interface ReviewState {
  marks: readonly Mark[];
  activeId: string | null;
  /** Counts the times a new mark became active, so the view scrolls once per change. */
  activeSeq: number;
  /** The mark last reached by keyboard or pointer, while the cursor stays on it. */
  reached: { id: string; card: boolean } | null;
}

const setMarks = StateEffect.define<readonly ReviewMark[]>();
const reach = StateEffect.define<{ id: string; card: boolean }>();

const reviewField = StateField.define<ReviewState>({
  create: () => ({ marks: [], activeId: null, activeSeq: 0, reached: null }),
  update(value, tr) {
    let { marks, activeId, activeSeq, reached } = value;
    // Marks are positions in the text they were read for. Mapped through an edit they stay
    // right; squeezed through the replacement of the whole text they would land anywhere, so
    // they go until the next read (the reader reads again after any change from outside).
    if (tr.docChanged && marks.length > 0) marks = replacesAll(tr) ? [] : marks.map((m) => mapMark(m, tr.changes));
    let reachedNow = false;
    for (const e of tr.effects) {
      if (e.is(setMarks)) {
        const read = readMarks(e.value, tr.newDoc.length);
        // Marks past the end of a text a binding is still filling belong to text that has not
        // arrived: draw none of this read rather than the ones that happen to fit, which may sit
        // on the wrong words. The next change from outside reads again.
        marks = read.pastEnd && tr.state.facet(optionsFacet)?.textFromBinding ? [] : read.marks;
        const active = marks.find((m) => m.active)?.id ?? null;
        if (active !== activeId) {
          activeId = active;
          if (active !== null) activeSeq++;
        }
      } else if (e.is(reach)) {
        reached = e.value;
        reachedNow = true;
      }
    }
    if (!reachedNow && reached && (tr.docChanged || tr.selection)) reached = null;
    if (marks === value.marks && activeId === value.activeId && reached === value.reached) return value;
    return { marks, activeId, activeSeq, reached };
  },
  provide: (field) =>
    showTooltip.compute([field, optionsFacet], (state) => {
      const { reached, marks } = state.field(field);
      const options = state.facet(optionsFacet);
      const mark = reached?.card ? marks.find((m) => m.id === reached.id) : undefined;
      return mark && options ? cardTooltip(mark, options.texts) : null;
    }),
});

function label(m: Mark, texts: ReviewTexts): string {
  if (m.kind === 'comment') return texts.comment(m.author);
  if (m.kind === 'insert') return texts.insertion(m.author);
  return texts.deletion(m.author);
}

/** A deletion's text on one line: each line break shown as ↵, nothing but spaces as ␣. */
const oneLine = (text: string) => text.replace(/[ ]*\n[ ]*/g, ' ↵ ').trim() || '␣';

function cardTooltip(m: Mark, texts: ReviewTexts): Tooltip {
  return {
    pos: m.from,
    above: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-review-reveal';
      const title = document.createElement('div');
      title.className = 'cm-review-revealTitle';
      title.textContent = label(m, texts);
      dom.append(title);
      if (m.kind === 'delete') {
        const shown = cut(m.text.trim(), REVEAL_TEXT_LENGTH);
        const body = document.createElement('div');
        body.className = 'cm-review-revealText';
        body.dir = 'auto';
        // Scrolls when long; focusable so a keyboard can scroll it.
        body.tabIndex = 0;
        body.textContent = shown.text;
        dom.append(body);
        if (shown.cut) {
          const note = document.createElement('div');
          note.className = 'cm-review-revealNote';
          note.textContent = texts.shortened;
          dom.append(note);
        }
      }
      return { dom };
    },
  };
}

function announcement(m: Mark, index: number, total: number, texts: ReviewTexts): string {
  let what = label(m, texts);
  if (m.kind === 'delete') {
    if (m.text.trim() === '') {
      const lineBreaks = m.text.split('\n').length - 1;
      what = `${what}. ${texts.removedText(texts.blank(m.text.length - lineBreaks, lineBreaks))}`;
    } else {
      const shown = cut(m.text.replace(/\s+/g, ' ').trim(), ANNOUNCE_TEXT_LENGTH);
      what = `${what}. ${texts.removedText(shown.cut ? `${shown.text}…` : shown.text)}`;
    }
  }
  return texts.announce(what, index, total);
}

// ---------------------------------------------------------------------------------------
// Reaching marks: keyboard and pointer.

function marksOf(state: EditorState): readonly Mark[] {
  return (state.field(reviewField, false)?.marks ?? []).filter(drawable);
}

function goTo(view: EditorView, list: readonly Mark[], index: number, moveCursor: boolean): void {
  const options = view.state.facet(optionsFacet);
  const m = list[index];
  if (!options || !m) return;
  view.dispatch({
    selection: moveCursor ? { anchor: m.from } : undefined,
    scrollIntoView: moveCursor,
    effects: [reach.of({ id: m.id, card: true }), EditorView.announce.of(announcement(m, index + 1, list.length, options.texts))],
  });
  options.selectMark(m.id);
}

function step(direction: 1 | -1): Command {
  return (view) => {
    const options = view.state.facet(optionsFacet);
    if (!options || view.state.field(reviewField, false) === undefined) return false;
    const list = marksOf(view.state);
    if (list.length === 0) {
      view.dispatch({ effects: EditorView.announce.of(options.texts.none) });
      return true;
    }
    const head = view.state.selection.main.head;
    const reached = view.state.field(reviewField).reached;
    const current = reached ? list.findIndex((m) => m.id === reached.id) : -1;
    let index: number;
    if (current >= 0) index = (current + direction + list.length) % list.length;
    else if (direction > 0) {
      index = list.findIndex((m) => m.from >= head);
      if (index < 0) index = 0;
    } else {
      index = list.findLastIndex((m) => m.from < head);
      if (index < 0) index = list.length - 1;
    }
    goTo(view, list, index, true);
    return true;
  };
}

/** Goes to the next mark after the cursor (wrapping round), tells the panel and says what it is. */
export const nextMark: Command = step(1);
/** Goes to the mark before the cursor (wrapping round). */
export const previousMark: Command = step(-1);

/** The marks covering `pos`: deletions there first, then the shortest comment or insertion. */
function marksAt(list: readonly Mark[], pos: number): number[] {
  const at = list.map((m, i) => ({ m, i })).filter(({ m }) => (m.kind === 'delete' ? m.from === pos : m.from <= pos && pos <= m.to));
  return at.sort((a, b) => a.m.to - a.m.from - (b.m.to - b.m.from)).map(({ i }) => i);
}

/** Selects the mark at the cursor in the panel and says what it is (or that there is none). */
export const openMarkAtCursor: Command = (view) => {
  const options = view.state.facet(optionsFacet);
  if (!options || view.state.field(reviewField, false) === undefined) return false;
  const list = marksOf(view.state);
  const reached = view.state.field(reviewField).reached;
  const reachedIndex = reached ? list.findIndex((m) => m.id === reached.id) : -1;
  const [first] = marksAt(list, view.state.selection.main.head);
  const index = reachedIndex >= 0 ? reachedIndex : first;
  if (index === undefined) {
    view.dispatch({ effects: EditorView.announce.of(options.texts.noneHere) });
    return true;
  }
  goTo(view, list, index, false);
  return true;
};

/** Calls addComment with the main selection, when it is not empty and commenting is offered. */
export const addCommentOnSelection: Command = (view) => {
  const options = view.state.facet(optionsFacet);
  const { from, to, empty } = view.state.selection.main;
  if (!options?.commentable || view.state.readOnly || empty) return false;
  options.addComment({ from, to });
  return true;
};

/** A click (not a drag) inside a drawn mark selects the innermost mark there. */
const pointer = EditorView.domEventHandlers({
  click(event, view) {
    const options = view.state.facet(optionsFacet);
    if (!options || !view.state.selection.main.empty || !(event.target instanceof Element)) return false;
    const target = event.target.closest('[data-review-id], [data-review-ids]');
    if (!target || !view.contentDOM.contains(target)) return false;
    const ids = new Set<string>();
    for (let el: Element | null = target; el && el !== view.contentDOM; el = el.parentElement) {
      const one = el.getAttribute('data-review-id');
      if (one) ids.add(one);
      for (const id of el.getAttribute('data-review-ids')?.split(' ') ?? []) if (id) ids.add(id);
    }
    const list = marksOf(view.state);
    const candidates = list.filter((m) => ids.has(m.id) && m.kind !== 'delete');
    const inner = candidates.sort((a, b) => a.to - a.from - (b.to - b.from))[0];
    if (!inner) return false;
    view.dispatch({ effects: reach.of({ id: inner.id, card: false }) });
    options.selectMark(inner.id);
    return false;
  },
});

// ---------------------------------------------------------------------------------------
// Drawing: only the marks in the viewport.

class DeletionWidget extends WidgetType {
  constructor(
    readonly id: string,
    readonly preview: string,
    readonly line: string,
    readonly active: boolean,
  ) {
    super();
  }

  override eq(other: DeletionWidget): boolean {
    return other.id === this.id && other.preview === this.preview && other.line === this.line && other.active === this.active;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('span');
    dom.className = this.active ? 'cm-review-deletion cm-review-active' : 'cm-review-deletion';
    dom.contentEditable = 'false';
    // The removed text is not part of the line; it is announced when the mark is reached.
    dom.setAttribute('aria-hidden', 'true');
    dom.dir = 'auto';
    dom.dataset['reviewId'] = this.id;
    dom.style.borderInlineStartColor = this.line;
    const text = document.createElement('span');
    text.className = 'cm-review-deletionText';
    text.textContent = this.preview;
    dom.append(text);
    dom.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const list = marksOf(view.state);
      const index = list.findIndex((m) => m.id === this.id);
      const m = list[index];
      if (!m) return;
      view.focus();
      goTo(view, list, index, true);
    });
    return dom;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

function preview(text: string): string {
  const shown = cut(oneLine(text), DELETION_PREVIEW_LENGTH);
  return shown.cut ? `${shown.text}…` : shown.text;
}

function decorationsFor(view: EditorView): DecorationSet {
  const marks = view.state.field(reviewField, false)?.marks ?? [];
  if (marks.length === 0) return Decoration.none;
  const theme = view.state.facet(EditorView.darkTheme) ? 'dark' : 'light';
  const { from: top, to: bottom } = view.viewport;
  const ranges: Range<Decoration>[] = [];
  const comments: Mark[] = [];
  const lines = new Map<string, string>();
  const lineOf = (color: string) => {
    let line = lines.get(color);
    if (line === undefined) {
      line = markLineColour(color, theme);
      lines.set(color, line);
    }
    return line;
  };
  for (const m of marks) {
    if (m.to < top || m.from > bottom || !drawable(m)) continue;
    if (m.kind === 'comment') comments.push(m);
    else if (m.kind === 'insert') {
      ranges.push(
        Decoration.mark({
          class: m.active ? 'cm-review-insert cm-review-active' : 'cm-review-insert',
          attributes: { 'data-review-id': m.id, style: `text-decoration-color: ${lineOf(m.color)}` },
        }).range(m.from, m.to),
      );
    } else {
      ranges.push(Decoration.widget({ widget: new DeletionWidget(m.id, preview(m.text), lineOf(m.color), m.active), side: -1 }).range(m.from));
    }
  }
  // Comments may overlap: draw each stretch between two comment edges once, with the ids of
  // every comment over it (innermost first) and stronger when more than one covers it.
  if (comments.length > 0) {
    const edges = [...new Set(comments.flatMap((c) => [Math.max(c.from, top), Math.min(c.to, bottom)]))].sort((a, b) => a - b);
    for (let i = 0; i + 1 < edges.length; i++) {
      const from = edges[i] ?? 0;
      const to = edges[i + 1] ?? 0;
      const over = comments.filter((c) => c.from <= from && c.to >= to).sort((a, b) => a.to - a.from - (b.to - b.from));
      const inner = over[0];
      if (!inner) continue;
      let cls = 'cm-review-comment';
      if (over.length > 1) cls += ' cm-review-comment-overlap';
      if (over.some((c) => c.active)) cls += ' cm-review-active';
      ranges.push(
        Decoration.mark({
          class: cls,
          attributes: { 'data-review-ids': over.map((c) => c.id).join(' '), style: `border-bottom-color: ${lineOf(inner.color)}` },
        }).range(from, to),
      );
    }
  }
  return Decoration.set(ranges, true);
}

class MarksView implements PluginValue {
  decorations: DecorationSet;
  constructor(view: EditorView) {
    this.decorations = decorationsFor(view);
  }

  update(u: ViewUpdate): void {
    const before = u.startState.field(reviewField, false);
    const after = u.state.field(reviewField, false);
    if (before !== after || u.viewportChanged || u.startState.facet(EditorView.darkTheme) !== u.state.facet(EditorView.darkTheme)) {
      this.decorations = decorationsFor(u.view);
    }
    if (after && before && after.activeSeq !== before.activeSeq) scrollToActive(u.view);
  }
}

/** Scrolls the active mark into view when none of it is visible; never moves focus or the cursor. */
function scrollToActive(view: EditorView): void {
  view.requestMeasure({
    read(v) {
      const state = v.state.field(reviewField, false);
      const m = state?.marks.find((x) => x.id === state.activeId);
      if (!m) return null;
      const box = v.scrollDOM.getBoundingClientRect();
      const start = v.coordsAtPos(m.from, 1);
      const end = v.coordsAtPos(m.to, -1);
      const visible = (c: { top: number; bottom: number } | null) => c !== null && c.bottom > box.top && c.top < box.bottom;
      return visible(start) || visible(end) ? null : m.from;
    },
    write(pos, v) {
      if (pos === null) return;
      queueMicrotask(() => v.dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, v.state.doc.length), { y: 'center' }) }));
    },
  });
}

// Lowest precedence: the marks wrap (are drawn outside) the lint underline, search matches and other people's
// selections, so those stay drawn on top of a comment's fill.
const marksView = Prec.lowest(ViewPlugin.fromClass(MarksView, { decorations: (v) => v.decorations }));

/**
 * The selection over a filled mark (a comment, the active mark). CodeMirror draws the selection
 * in a layer under the text, which a mark's fill would hide; this paints the selection's colour
 * inside the mark instead, so selected text in a comment still looks selected.
 */
function selectedFor(view: EditorView): DecorationSet {
  const state = view.state.field(reviewField, false);
  if (!state || state.marks.length === 0 || view.state.selection.ranges.every((r) => r.empty)) return Decoration.none;
  const { from: top, to: bottom } = view.viewport;
  const ranges: Range<Decoration>[] = [];
  const selected = Decoration.mark({ class: 'cm-review-selected' });
  for (const r of view.state.selection.ranges) {
    if (r.empty || r.to < top || r.from > bottom) continue;
    for (const m of state.marks) {
      if (m.kind === 'delete' || !(m.kind === 'comment' || m.active)) continue;
      const from = Math.max(r.from, m.from, top);
      const to = Math.min(r.to, m.to, bottom);
      if (from < to) ranges.push(selected.range(from, to));
    }
  }
  return Decoration.set(ranges, true);
}

const selectionOverMarks = ViewPlugin.define(
  (view) => ({
    decorations: selectedFor(view),
    update(u: ViewUpdate) {
      if (u.selectionSet || u.viewportChanged || u.startState.field(reviewField, false) !== u.state.field(reviewField, false)) {
        this.decorations = selectedFor(u.view);
      }
    },
  }),
  { decorations: (v) => v.decorations },
);

// ---------------------------------------------------------------------------------------
// Reading the source.

const readers = new WeakMap<ReviewMarksSource, Extension>();

/** Reads the source when it reports a change, at most once a microtask, never during an IME composition. */
function readerFor(source: ReviewMarksSource): Extension {
  let reader = readers.get(source);
  if (reader) return reader;
  reader = ViewPlugin.define((view) => {
    let scheduled = false;
    let destroyed = false;
    const read = (): void => {
      if (destroyed) return;
      // Redrawing during a composition could disturb it: wait until it ends.
      if (view.compositionStarted) {
        setTimeout(read, 30);
        return;
      }
      view.dispatch({ effects: setMarks.of(source.marks()) });
    };
    const schedule = (): void => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        read();
      });
    };
    const unsubscribe = source.onChange(schedule);
    schedule();
    return {
      update(u: ViewUpdate) {
        // A change that is not the user's (a binding filling the text, a peer's edit, a whole
        // file loaded): read again, so the marks match the text that is there now, whatever
        // the order in which the text and the first read arrived. Microtask, so before paint.
        if (u.transactions.some((tr) => tr.docChanged && tr.annotation(Transaction.userEvent) === undefined)) schedule();
      },
      destroy() {
        destroyed = true;
        unsubscribe();
      },
    };
  });
  readers.set(source, reader);
  return reader;
}

// ---------------------------------------------------------------------------------------
// The add-comment control.

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const SVG_NS = 'http://www.w3.org/2000/svg';

function commentIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const d of ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 'M12 7v6', 'M9 10h6']) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/**
 * A small button in a strip kept free at the end of the lines, level with the line where the
 * selection started (its anchor, which stays put while the selection grows), so it never
 * covers the selected text and does not jump while the selection is extended. It sits after
 * the text in the tab order: Tab reaches it once Ctrl-m (Shift-Alt-m on macOS), CodeMirror's
 * switch between Tab indenting and Tab moving focus, is pressed. The shortcut does the same.
 */
class CommentControl implements PluginValue {
  button: HTMLButtonElement | null = null;
  constructor(readonly view: EditorView) {
    this.sync();
  }

  update(u: ViewUpdate): void {
    if (u.selectionSet || u.docChanged || u.geometryChanged || u.viewportChanged || u.startState.facet(optionsFacet) !== u.state.facet(optionsFacet)) {
      this.sync();
    }
  }

  sync(): void {
    const { view } = this;
    const options = view.state.facet(optionsFacet);
    const selection = view.state.selection.main;
    if (!options?.commentable || view.state.readOnly || selection.empty) {
      this.remove();
      return;
    }
    const button = this.button ?? this.create();
    button.setAttribute('aria-label', options.texts.addComment);
    button.title = options.texts.addComment;
    const anchor = selection.anchor;
    view.requestMeasure({
      key: this,
      read: (v) => {
        const c = v.coordsAtPos(anchor, anchor === selection.from ? 1 : -1);
        if (!c) return null;
        const box = v.scrollDOM.getBoundingClientRect();
        return c.top + (c.bottom - c.top) / 2 - box.top + v.scrollDOM.scrollTop;
      },
      write: (middle) => {
        if (middle === null) {
          button.style.display = 'none';
          return;
        }
        button.style.display = '';
        button.style.top = `${Math.round(middle - 12)}px`;
      },
    });
  }

  create(): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-review-addComment';
    button.setAttribute('aria-keyshortcuts', isMac ? 'Meta+Alt+M' : 'Control+Alt+M');
    button.append(commentIcon());
    // Keep the editor's focus and selection on a pointer press.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      const options = this.view.state.facet(optionsFacet);
      const { from, to, empty } = this.view.state.selection.main;
      if (options?.commentable && !empty) options.addComment({ from, to });
    });
    this.view.scrollDOM.append(button);
    this.button = button;
    return button;
  }

  remove(): void {
    this.button?.remove();
    this.button = null;
  }

  destroy(): void {
    this.remove();
  }
}

const commentControl = ViewPlugin.fromClass(CommentControl);
const commentable = EditorView.editorAttributes.of({ class: 'cm-review-commentable' });

// ---------------------------------------------------------------------------------------

const light = reviewColours.light;
const dark = reviewColours.dark;

const theme = EditorView.baseTheme({
  '.cm-review-comment': { borderBottom: '2px dotted' },
  '&light .cm-review-comment': { backgroundColor: light.comment },
  '&dark .cm-review-comment': { backgroundColor: dark.comment },
  '&light .cm-review-comment-overlap': { backgroundColor: light.commentOverlap },
  '&dark .cm-review-comment-overlap': { backgroundColor: dark.commentOverlap },
  '.cm-review-insert': {
    textDecorationLine: 'underline',
    textDecorationStyle: 'solid',
    textDecorationThickness: '2px',
    textUnderlineOffset: '0.3em',
  },
  '.cm-review-deletion': {
    userSelect: 'none',
    whiteSpace: 'nowrap',
    unicodeBidi: 'isolate',
    borderInlineStart: '2px solid',
    borderRadius: '2px',
    paddingInline: '2px',
    marginInline: '1px',
    cursor: 'pointer',
  },
  '&light .cm-review-deletion': { backgroundColor: light.deletion },
  '&dark .cm-review-deletion': { backgroundColor: dark.deletion },
  '.cm-review-deletionText': { textDecorationLine: 'line-through', textDecorationThickness: '1px' },
  '.cm-review-active': { outlineStyle: 'solid', outlineWidth: '2px', outlineOffset: '2px' },
  '&light .cm-review-active': { outlineColor: light.activeRing, backgroundColor: light.active },
  '&dark .cm-review-active': { outlineColor: dark.activeRing, backgroundColor: dark.active },
  '&light .cm-review-selected': { backgroundColor: editorPalettes.light.selection },
  '&dark .cm-review-selected': { backgroundColor: editorPalettes.dark.selection },
  '.cm-review-reveal': { padding: '4px 8px', maxWidth: '28em', fontFamily: 'ui-sans-serif, system-ui, sans-serif', fontSize: '12px' },
  '.cm-review-revealTitle': { fontWeight: '600' },
  '.cm-review-revealText': {
    marginTop: '2px',
    maxHeight: '10em',
    overflowY: 'auto',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    textDecorationLine: 'line-through',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  },
  '.cm-review-revealNote': { marginTop: '2px', fontStyle: 'italic' },
  '&.cm-review-commentable .cm-content': { paddingRight: '32px' },
  '.cm-review-addComment': {
    position: 'absolute',
    right: '4px',
    zIndex: '5',
    width: '24px',
    height: '24px',
    padding: '0',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: '6px',
    border: '1px solid',
    cursor: 'pointer',
  },
  '&light .cm-review-addComment': {
    backgroundColor: editorPalettes.light.popover,
    color: editorPalettes.light.popoverForeground,
    borderColor: editorPalettes.light.mutedForeground,
  },
  '&dark .cm-review-addComment': {
    backgroundColor: editorPalettes.dark.popover,
    color: editorPalettes.dark.popoverForeground,
    borderColor: editorPalettes.dark.mutedForeground,
  },
  '.cm-review-addComment:focus-visible': { outline: '2px solid', outlineOffset: '1px' },
  '&light .cm-review-addComment:focus-visible': { outlineColor: light.activeRing },
  '&dark .cm-review-addComment:focus-visible': { outlineColor: dark.activeRing },
});

/**
 * Everything the review needs, for the editor's review compartment. With no source and no
 * commenting, nothing. The source is read when it reports a change (and once at the start);
 * between two reads the marks move with the text.
 */
export function reviewExtension(options: ReviewOptions): Extension {
  const { source, ...rest } = options;
  if (!source && !rest.commentable) return [];
  return [
    optionsFacet.of(rest),
    theme,
    source ? [reviewField, readerFor(source), marksView, selectionOverMarks, pointer] : [],
    rest.commentable ? [commentControl, commentable] : [],
    keymap.of([
      ...(source
        ? [
            { key: reviewKeys.next, run: nextMark, preventDefault: true },
            { key: reviewKeys.previous, run: previousMark, preventDefault: true },
            { key: reviewKeys.open, run: openMarkAtCursor, preventDefault: true },
          ]
        : []),
      ...(rest.commentable ? [{ key: reviewKeys.addComment, run: addCommentOnSelection, preventDefault: true }] : []),
    ]),
  ];
}
