import type { TextRange } from '@core/domain';
import { EditorState, type Extension, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useT } from '@lib/i18n';
import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { placeDiagnostics, type EditorDiagnostic } from './diagnostics';
import {
  ariaLabelExtension,
  compartments,
  editorExtensions,
  fontSizeExtension,
  lineWrappingExtension,
  phrasesExtension,
  readOnlyExtension,
  remoteCursorsCompartment,
} from './extensions';
import { completionExtension, completionSourceExtension, type CompletionSource } from './completion';
import { formatExtension, runFormat, type FormatCommand, type FormatState } from './format';
import { insertText } from './insert';
import { keyBindingsExtension, type KeyBindings, type KeyBindingTexts } from './key-bindings';
import type { RemoteCursorSource } from './remote-cursors';
import { cursorPlace, reveal, showInPdfExtension } from './reveal';
import { reviewExtension, type ReviewMarksSource, type ReviewOptions, type ReviewTexts } from './review-marks';
import {
  cleanSuggestions,
  forgetMisspelling,
  replaceMisspelling,
  shownWord,
  spellingExtension,
  spellingKeyCheck,
  type SpellingAnchor,
  type SpellingConfig,
  type SpellingMenuRequest,
  type SpellingSource,
  type SpellingTarget,
  type SpellingTexts,
} from './spelling';
import { SpellingMenu, type SpellingMenuTexts } from './SpellingMenu';
import { editorThemeFor } from './theme';
import { visualExtension, type EditorMode, type MathLoader, type VisualSettings } from './visual/index';
import { tableTextsFrom, tableTextsSample } from './visual/table/texts';
import { LABELLED_ENVIRONMENTS, type VisualTexts } from './visual/texts';
import type { PasteTexts } from './visual/paste';

export type { EditorMode, MathLoader, MathRenderer } from './visual/index';

export type { CompletionItem, CompletionSource } from './completion';
export type { FormatCommand, FormatState } from './format';
export { formatKeyCollisions, formatKeys } from './format';
export type { KeyBindings } from './key-bindings';
export { keyBindingCollisions } from './key-bindings';
export type { EditorDiagnostic } from './diagnostics';
export type { RemoteCursor, RemoteCursorSource } from './remote-cursors';
export type { ReviewMark, ReviewMarksSource } from './review-marks';
export type { SpellingSource } from './spelling';
export { spellingKeys } from './spelling';
export { showInPdfKey } from './reveal';
export interface EditorApi {
  revealLine(line: number): void;
  focus(): void;
  /**
   * Scrolls to `line` (1-based, clamped to the text), puts the cursor at `column` (0-based,
   * clamped to the line; its start when not given) and marks the line briefly (a ring, not a
   * colour alone; see reveal.ts). Takes the focus only with `{ focus: true }`.
   */
  reveal(line: number, column?: number, options?: { focus?: boolean }): void;
  /** Runs "show in PDF" at the cursor, as its shortcut does (for the app's own control); nothing without onShowInPdf. */
  showInPdf(): void;
  /**
   * Inserts `text` at the cursor, replacing the selection (at every cursor when there are
   * several), as one undo step of its own, as typing it would (the same user event, so it is
   * a tracked edit when track changes is on). The cursor goes `cursorOffset` characters into
   * the inserted text (clamped to it; its end when not given), so `\frac{}{}` with offset 6
   * leaves it in the first braces. Does not take the focus. Nothing in a read-only editor.
   */
  insert(text: string, opts?: { cursorOffset?: number }): void;
  /** A toolbar command on the selection, in both modes: one undo step, the user's edit for tracking, nothing in a read-only editor (format.ts). */
  format(command: FormatCommand): void;
}
export interface LatexEditorProps {
  binding?: Extension;          // supplies the document content, for example a Yjs binding
  initialText?: string;         // used when there is no binding
  diagnostics: readonly EditorDiagnostic[];
  /**
   * The user cannot change the text (typing, paste, drop, cut, undo, redo, commands);
   * changes a binding brings from peers still appear. Announced as read-only.
   */
  readOnly?: boolean;
  remoteCursors?: RemoteCursorSource;   // other people's cursors in this file, for example from @lib/collab-yjs remoteCursorSource
  theme: 'light' | 'dark';
  ariaLabel: string;            // accessible name of the editing area
  phrases?: Readonly<Record<string, string>>;   // translations for CodeMirror's own panels (EditorState.phrases)
  /**
   * Comments and tracked changes in this file, for example from @lib/collab-yjs reviewMarksSource.
   * Drawn in a read-only editor too. See review-marks.ts for how each kind is drawn and reached.
   */
  reviewMarks?: ReviewMarksSource;
  /** A mark was clicked or reached by keyboard (next, previous, open at the cursor). */
  onSelectMark?(id: string): void;
  /**
   * The user asked to comment on the selection (the control beside it, or Mod-Alt-m).
   * Neither is offered without this prop or in a read-only editor.
   */
  onAddComment?(range: TextRange): void;
  /**
   * The user asked where the cursor's line is in the PDF (the shortcut showInPdfKey,
   * Mod-Alt-Enter). Line 1-based, column 0-based. Offered in a read-only editor too.
   * Not offered without this prop.
   */
  onShowInPdf?(place: { line: number; column: number }): void;
  /**
   * For tests and stories only: how long a revealed line stays marked, in milliseconds,
   * instead of about two seconds. `Infinity` holds it, for stable screenshots.
   */
  testRevealDurationMs?: number;
  /**
   * Where labels, citation keys and file paths are completed from (completion.ts). Without it
   * only LaTeX commands and environments are completed.
   */
  completion?: CompletionSource;
  /**
   * Whether the completion list opens by itself as the user types (the default). False: it
   * opens only on request (Ctrl-Space; M-/ with Emacs keys), still with the `completion`
   * source's items. Changes in place.
   */
  completeWhileTyping?: boolean;
  /** Vim or Emacs keys instead of CodeMirror's (key-bindings.ts). Changes in place, keeping the text, selection and undo history. */
  keyBindings?: KeyBindings;
  /** The text size in CSS pixels, 8 to 48; 14 when not given. Changes in place, keeping the text at the top of the view. */
  fontSize?: number;
  /** Long lines wrap at the edge of the editor (the default) or scroll sideways. Changes in place. */
  lineWrapping?: boolean;
  /**
   * Where words are checked (spelling.ts). Absent: nothing is checked. Not used in a read-only
   * editor. Misspellings get a wavy underline; on one, the context menu (and Mod-., Shift-F10, the
   * context menu key) opens a menu of suggestions. A new object, or a new `key`, forgets every
   * answer and checks again; the same object with the same key keeps them. Changes in place.
   */
  spelling?: SpellingSource;
  /**
   * 'source' (the default) or 'visual': the same text, drawn with headings, styled text, lists,
   * chips for citations and references, and typeset formulas wherever the selection is not
   * (visual/field.ts). The text never changes. Changes in place, keeping the text at the top of
   * the view (also in a hidden editor, which builds nothing until it is shown); announced.
   */
  mode?: EditorMode;
  /**
   * Formulas in visual mode: called once, when a formula is first to be drawn (never in source
   * mode, never in a hidden editor); the renderer then typesets synchronously, returning null for
   * a formula it rejects (shown as source with a quiet mark). Absent: formulas stay source. The
   * editor does not import a math library. Changes in place.
   */
  math?: MathLoader;
  /** What the toolbar shows as pressed at the selection: called at start and whenever it changes (format.ts). */
  onFormatState?(state: FormatState): void;
  /**
   * The project's images in visual mode (visual/figures.ts): given a path relative to the
   * project root as `\includegraphics` names it (an extension added as LaTeX would), a URL of
   * that file (a blob: or same-origin URL; anything else is not shown), or null when there is
   * none or it cannot be shown. Asked once per path, only for images near the visible area of a
   * shown editor. Absent: placeholders. A new function asks again for every image; the old URLs
   * stop being used (revoking them is the app's). Changes in place.
   */
  images?: (path: string) => Promise<string | null>;
  onReady?(api: EditorApi): void;
}

const HOST_STYLE = { height: '100%', width: '100%', overflow: 'hidden' } as const;

// Placeholders for the values a review text takes, filled in when it is used. Control
// characters, so a name or a text (cleaned of them) can never contain one.
const AUTHOR = '\u0001a';
const TEXT = '\u0001t';
const INDEX = '\u0001i';
const TOTAL = '\u0001n';

type EditorT = ReturnType<typeof useT<'editor'>>;

/** The review texts in the current language, with placeholders: plain strings, cheap to compare. */
function reviewTemplates(t: EditorT) {
  return {
    comment: t('reviewMarks.comment', { author: AUTHOR }),
    insertion: t('reviewMarks.insertion', { author: AUTHOR }),
    deletion: t('reviewMarks.deletion', { author: AUTHOR }),
    removedText: t('reviewMarks.removedText', { text: TEXT }),
    announce: t('reviewMarks.announce', { mark: TEXT, index: INDEX, total: TOTAL }),
    none: t('reviewMarks.none'),
    noneHere: t('reviewMarks.noneHere'),
    addComment: t('reviewMarks.addComment'),
    shortened: t('reviewMarks.shortened'),
  };
}

/**
 * The review texts. `t` is read when a text is used (the counted ones need i18next's plural
 * forms); `templates` changes with the language, which is what rebuilds the texts.
 */
function reviewTexts(templates: ReturnType<typeof reviewTemplates>, t: EditorT): ReviewTexts {
  const fill = (template: string, values: Record<string, string>) =>
    Object.entries(values).reduce((text, [placeholder, value]) => text.split(placeholder).join(value), template);
  return {
    comment: (author) => fill(templates.comment, { [AUTHOR]: author }),
    insertion: (author) => fill(templates.insertion, { [AUTHOR]: author }),
    deletion: (author) => fill(templates.deletion, { [AUTHOR]: author }),
    removedText: (text) => fill(templates.removedText, { [TEXT]: text }),
    blank: (spaces, lineBreaks) => {
      const s = t('reviewMarks.spaces', { count: spaces });
      const l = t('reviewMarks.lineBreaks', { count: lineBreaks });
      if (spaces > 0 && lineBreaks > 0) return t('reviewMarks.spacesAndLineBreaks', { spaces: s, lineBreaks: l });
      return lineBreaks > 0 ? l : s;
    },
    announce: (mark, index, total) => fill(templates.announce, { [TEXT]: mark, [INDEX]: String(index), [TOTAL]: String(total) }),
    none: templates.none,
    noneHere: templates.noneHere,
    addComment: templates.addComment,
    shortened: templates.shortened,
  };
}
const NO_PHRASES: Readonly<Record<string, string>> = {};

/** What the spelling keys say, in the current language. Read when a text is used. */
function spellingTexts(t: EditorT): SpellingTexts {
  return {
    reached: (word, index, total) => t('spelling.reached', { word, index, total }),
    noneFound: t('spelling.noneFound'),
    noneHere: t('spelling.noneHere'),
  };
}

function spellingMenuTexts(t: EditorT): SpellingMenuTexts {
  return {
    label: (word) => t('spelling.menuLabel', { word }),
    loading: t('spelling.loading'),
    none: t('spelling.none'),
    learn: t('spelling.learn'),
  };
}

/** The menu on a misspelling, while open and while it closes. */
interface SpellingMenuState {
  open: boolean;
  /** The source it was opened for: not shown for another one, or once the prop is gone. */
  source: SpellingSource;
  target: SpellingTarget;
  anchor: SpellingAnchor;
  suggestions: readonly string[] | null;
  learnable: boolean;
}

/** What the Vim and Emacs modes say, in the current language. */
function keyBindingTexts(t: EditorT): KeyBindingTexts {
  return {
    modeLine: t('keyBindings.modeLine'),
    commandLine: t('keyBindings.commandLine'),
    modes: {
      normal: t('keyBindings.modes.normal'),
      insert: t('keyBindings.modes.insert'),
      visual: t('keyBindings.modes.visual'),
      visualLine: t('keyBindings.modes.visualLine'),
      visualBlock: t('keyBindings.modes.visualBlock'),
      replace: t('keyBindings.modes.replace'),
    },
  };
}

/** What the visual mode says, in the current language. Read when a text is used. */
function visualTextsFor(t: EditorT): VisualTexts {
  return {
    citation: (keys) => t('visual.citation', { keys }),
    reference: (key) => t('visual.reference', { key }),
    label: (key) => t('visual.label', { key }),
    footnote: (text) => t('visual.footnote', { text }),
    formula: (source) => t('visual.formula', { source }),
    formulaRejected: t('visual.formulaRejected'),
    begin: (e) => t(`visual.environments.${e}`),
    end: (e) => t(`visual.environments.${e}End`),
    visualMode: t('visual.visualMode'),
    sourceMode: t('visual.sourceMode'),
    preamble: (count) => t('visual.preamble', { count }),
    showPreamble: t('visual.showPreamble'),
    titleBlock: t('visual.titleBlock'),
    today: t('visual.today'),
    thanksLeftOut: t('visual.thanksLeftOut'),
    caption: t('visual.caption'),
    image: (path) => t('visual.image', { path }),
    imageMissing: (path) => t('visual.imageMissing', { path }),
    imagePdf: (path) => t('visual.imagePdf', { path }),
    imageNotShown: (path) => t('visual.imageNotShown', { path }),
    imageFailed: (path) => t('visual.imageFailed', { path }),
    table: tableTextsFrom((key, vars) => String(t(key as never, vars as never))),
  };
}

/**
 * What a formatted paste in visual mode says (visual/paste.ts). Not part of visualTextsKey: the
 * visual texts change with every language, which already reconfigures the mode, and this with it.
 */
function visualPasteTextsFor(t: EditorT): PasteTexts {
  return {
    control: t('visualPaste.control'),
    menu: t('visualPaste.menu'),
    keep: t('visualPaste.keep'),
    plain: t('visualPaste.plain'),
    pasted: t('visualPaste.pasted'),
    dropped: {
      image: t('visualPaste.dropped.image'),
      media: t('visualPaste.dropped.media'),
      script: t('visualPaste.dropped.script'),
      style: t('visualPaste.dropped.style'),
      comment: t('visualPaste.dropped.comment'),
      formControl: t('visualPaste.dropped.formControl'),
      iframe: t('visualPaste.dropped.iframe'),
      embed: t('visualPaste.dropped.embed'),
      math: t('visualPaste.dropped.math'),
      other: t('visualPaste.dropped.other'),
    },
    needs: (packages) => t('visualPaste.needs', { packages }),
    options: (key) => t('visualPaste.options', { key }),
    plainDone: t('visualPaste.plainDone'),
  };
}

/** The visual mode's texts as one string, to tell when the language changed. */
function visualTextsKey(t: EditorT): string {
  const texts = visualTextsFor(t);
  return JSON.stringify([
    texts.citation(AUTHOR),
    texts.reference(AUTHOR),
    texts.label(AUTHOR),
    texts.footnote(AUTHOR),
    texts.formula(AUTHOR),
    texts.formulaRejected,
    ...LABELLED_ENVIRONMENTS.flatMap((e) => [texts.begin(e), texts.end(e)]),
    texts.visualMode,
    texts.sourceMode,
    ...[1, 2, 5].map((n) => texts.preamble(n)),
    ...[texts.showPreamble, texts.titleBlock, texts.today, texts.thanksLeftOut, texts.caption],
    ...[texts.image, texts.imageMissing, texts.imagePdf, texts.imageNotShown, texts.imageFailed].map((f) => f(AUTHOR)),
    ...(texts.table ? tableTextsSample(texts.table) : []),
  ]);
}

function announceIn(view: EditorView, text: string): void {
  if (view.dom.isConnected) view.dispatch({ effects: EditorView.announce.of(text) });
}

function apiFor(view: EditorView, revealDurationMs: () => number | undefined, onShowInPdf: () => LatexEditorProps['onShowInPdf']): EditorApi {
  return {
    insert(text, opts) {
      insertText(view, text, opts?.cursorOffset);
    },
    format(command) {
      runFormat(view, command);
    },
    showInPdf() {
      onShowInPdf()?.(cursorPlace(view));
    },
    reveal(line, column, options) {
      const durationMs = revealDurationMs();
      reveal(view, line, column, { focus: options?.focus === true, ...(durationMs === undefined ? {} : { durationMs }) });
    },
    revealLine(line) {
      const doc = view.state.doc;
      const number = Math.min(Math.max(Math.trunc(line) || 1, 1), doc.lines);
      const pos = doc.line(number).from;
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    },
    focus() {
      view.focus();
    },
  };
}

/**
 * CodeMirror 6 editor for one LaTeX file. Mount one per open file: `initialText` and
 * `binding` are read when the view is created (a new `binding` recreates the view);
 * `diagnostics`, `readOnly`, `remoteCursors`, `theme`, `ariaLabel`, `phrases`, `reviewMarks`, the
 * review callbacks, `onShowInPdf`, `completion`, `completeWhileTyping`, `keyBindings`, `fontSize`, `lineWrapping` and
 * `spelling`, `mode` and `math` update in place. Review texts, the modes' texts and the visual mode's texts come from the `editor` catalog of @lib/i18n.
 */
export function LatexEditor(props: LatexEditorProps): JSX.Element {
  const { binding, diagnostics, readOnly = false, remoteCursors, theme, ariaLabel, phrases = NO_PHRASES, reviewMarks } = props;
  const { completion, completeWhileTyping = true, keyBindings = 'default', fontSize, lineWrapping = true, spelling, mode = 'source', math } = props;
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const t = useT('editor');
  // The texts in the current language as one string: the review is reconfigured when it changes.
  const templatesKey = JSON.stringify(reviewTemplates(t));
  const keyTextsKey = JSON.stringify(keyBindingTexts(t));
  const visualKey = visualTextsKey(t);
  const commentable = props.onAddComment !== undefined && !readOnly;
  const showsInPdf = props.onShowInPdf !== undefined;
  // Latest props, read when the view is (re)created, without making the view depend on them.
  // Declared before the effect that creates the view, so it runs first.
  const latest = useRef({ props, readOnly, remoteCursors, phrases, diagnostics, t, commentable, hasBinding: binding !== undefined });
  const clamped = useRef(false);
  /** The size and wrapping the current view has: set when it is created, and by the two effects that change them. */
  const shown = useRef<{ fontSize: number | undefined; lineWrapping: boolean; visual: { mode: EditorMode; math: MathLoader | undefined; texts: string } }>({
    fontSize: undefined,
    lineWrapping: true,
    visual: { mode: 'source', math: undefined, texts: '' },
  });
  /** The visual mode's settings now, read through `latest`. */
  const visualSettings = (): VisualSettings => ({
    mode: latest.current.props.mode ?? 'source',
    math: latest.current.props.math,
    texts: visualTextsFor(latest.current.t),
    images: latest.current.props.images,
    paste: visualPasteTextsFor(latest.current.t),
  });
  useLayoutEffect(() => {
    latest.current = { props, readOnly, remoteCursors, phrases, diagnostics, t, commentable, hasBinding: binding !== undefined };
  });
  /** The review settings now. The callbacks read the props when called, so a new function on every render reconfigures nothing. */
  const reviewOptions = (): ReviewOptions => ({
    texts: reviewTexts(reviewTemplates(latest.current.t), latest.current.t),
    source: latest.current.props.reviewMarks,
    commentable: latest.current.commentable,
    textFromBinding: latest.current.hasBinding,
    selectMark: (id) => latest.current.props.onSelectMark?.(id),
    addComment: (range) => latest.current.props.onAddComment?.(range),
  });
  // The menu on a misspelling. `menuRequest` counts the menus opened, so suggestions that arrive
  // for an earlier one (or after the menu closed) are dropped; `closeReason` decides the focus.
  const [menu, setMenu] = useState<SpellingMenuState | null>(null);
  const menuRequest = useRef(0);
  const closeReason = useRef('');
  /** The menu opener of the latest render, for the spell check's config (which lives as long as its compartment). */
  const openMenuRef = useRef<(view: EditorView, source: SpellingSource, request: SpellingMenuRequest) => void>(() => undefined);
  /** The spell check's settings now, or null without a source or in a read-only editor. Read through `latest`. */
  const spellingConfig = (): SpellingConfig | null => {
    const source = latest.current.props.spelling;
    if (!source || latest.current.readOnly) return null;
    return {
      source,
      texts: () => spellingTexts(latest.current.t),
      openMenu: (view, request) => openMenuRef.current(view, source, request),
    };
  };
  /** Opens the menu and fetches the suggestions then (never before), saying what it holds. */
  const openSpellingMenu = (view: EditorView, source: SpellingSource, request: SpellingMenuRequest) => {
    const id = ++menuRequest.current;
    const word = request.target.word;
    const shown = shownWord(word);
    setMenu({ open: true, source, target: request.target, anchor: request.anchor, suggestions: null, learnable: typeof source.learn === 'function' });
    announceIn(view, latest.current.t('spelling.announceLoading', { word: shown }));
    let asked: Promise<unknown>;
    try {
      asked = Promise.resolve(source.suggest(word));
    } catch (error) {
      asked = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    void asked
      .then(cleanSuggestions, () => [])
      .then((suggestions) => {
        if (menuRequest.current !== id || viewRef.current !== view) return;
        setMenu((m) => (m?.open ? { ...m, suggestions } : m));
        const t = latest.current.t;
        announceIn(
          view,
          suggestions.length === 0 ? t('spelling.announceNone', { word: shown }) : t('spelling.announce', { word: shown, count: suggestions.length }),
        );
      });
  };
  useLayoutEffect(() => {
    openMenuRef.current = openSpellingMenu;
  });
  const closeSpellingMenu = (reason: string) => {
    closeReason.current = reason;
    menuRequest.current++;
    setMenu((m) => (m?.open ? { ...m, open: false } : m));
  };
  const chooseSuggestion = (suggestion: string) => {
    const view = viewRef.current;
    if (view && replaceMisspelling(view, suggestion)) announceIn(view, latest.current.t('spelling.replaced', { word: suggestion }));
  };
  const learnWord = (word: string) => {
    const view = viewRef.current;
    const source = latest.current.props.spelling;
    if (!view || !source?.learn) return;
    try {
      source.learn(word);
    } catch {
      // The source reports its own failures; the marks go anyway, as the user asked.
    }
    forgetMisspelling(view, word);
    announceIn(view, latest.current.t('spelling.learned', { word: shownWord(word) }));
  };
  /** The "show in PDF" callback: reads the prop when called, so a new function on every render reconfigures nothing. */
  const showInPdf = (): ((place: { line: number; column: number }) => void) | null =>
    latest.current.props.onShowInPdf ? (place) => latest.current.props.onShowInPdf?.(place) : null;

  useLayoutEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const { props: p, readOnly: ro, remoteCursors: rc, phrases: ph } = latest.current;
    const settings = {
      readOnly: ro,
      remoteCursors: rc,
      theme: p.theme,
      ariaLabel: p.ariaLabel,
      phrases: ph,
      review: reviewOptions(),
      showInPdf: showInPdf(),
      completion: p.completion,
      completeWhileTyping: p.completeWhileTyping ?? true,
      keyBindings: { mode: p.keyBindings ?? 'default', texts: keyBindingTexts(latest.current.t) },
      fontSize: p.fontSize,
      lineWrapping: p.lineWrapping ?? true,
      spelling: spellingConfig(),
      visual: visualSettings(),
    };
    const reapplyWhenTextArrives = EditorView.updateListener.of((update) => {
      // Diagnostics that arrived before the document (a binding fills it after mount)
      // were clamped to the lines that existed then; place them again once it grows.
      // Deferred: an update listener must not dispatch while the update runs.
      if (update.docChanged && clamped.current) {
        queueMicrotask(() => {
          if (viewRef.current === update.view) applyDiagnostics(update.view);
        });
      }
    });
    const state = EditorState.create({
      doc: binding === undefined ? (p.initialText ?? '') : '',
      extensions: [editorExtensions(settings, binding), reapplyWhenTextArrives, formatExtension(() => latest.current.props.onFormatState)],
    });
    const view = new EditorView({ state, parent });
    viewRef.current = view;
    shown.current = {
      fontSize: settings.fontSize,
      lineWrapping: settings.lineWrapping,
      visual: { mode: settings.visual.mode, math: settings.visual.math, texts: visualTextsKey(latest.current.t) },
    };
    applyDiagnostics(view);
    p.onReady?.(
      apiFor(
        view,
        () => latest.current.props.testRevealDurationMs,
        () => latest.current.props.onShowInPdf,
      ),
    );
    return () => {
      viewRef.current = null;
      view.destroy();
    };

    function applyDiagnostics(target: EditorView) {
      const placed = placeDiagnostics(target.state, latest.current.diagnostics);
      clamped.current = placed.clamped;
      target.dispatch(placed.spec);
    }
  }, [binding]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const placed = placeDiagnostics(view.state, diagnostics);
    clamped.current = placed.clamped;
    view.dispatch(placed.spec);
  }, [diagnostics]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.readOnly.reconfigure(readOnlyExtension(readOnly, binding !== undefined)) });
  }, [readOnly, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.remoteCursors.reconfigure(remoteCursorsCompartment(remoteCursors)) });
  }, [remoteCursors, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.review.reconfigure(reviewExtension(reviewOptions())) });
    // reviewOptions reads the values listed here through `latest`.
  }, [templatesKey, reviewMarks, commentable, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.showInPdf.reconfigure(showInPdfExtension(showInPdf())) });
    // showInPdf reads the prop through `latest`; only whether it is given matters here.
  }, [showsInPdf, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.spelling.reconfigure(spellingExtension(spellingConfig())) });
    // spellingConfig reads the prop and readOnly through `latest`.
  }, [spelling, readOnly, binding]);

  // The same source with a new key: the marks and the answers are void (spelling.ts reads the key).
  const spellingKey = spelling?.key;
  useEffect(() => {
    viewRef.current?.dispatch({ effects: spellingKeyCheck.of(null) });
  }, [spellingKey]);

  // The menu closes when the editor scrolls under it (it is anchored where the word was).
  const menuOpen = menu?.open === true;
  useEffect(() => {
    const view = viewRef.current;
    if (!menuOpen || !view) return;
    const close = () => closeSpellingMenu('scroll');
    view.scrollDOM.addEventListener('scroll', close, { passive: true });
    return () => view.scrollDOM.removeEventListener('scroll', close);
    // closeSpellingMenu only uses refs and the state setter.
  }, [menuOpen]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.theme.reconfigure(editorThemeFor(theme)) });
  }, [theme]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.completion.reconfigure(completionSourceExtension(completion)) });
  }, [completion, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.completeWhileTyping.reconfigure(completionExtension(completeWhileTyping)) });
  }, [completeWhileTyping, binding]);

  useEffect(() => {
    const view = viewRef.current;
    view?.dispatch({ effects: compartments.keyBindings.reconfigure(keyBindingsExtension({ mode: keyBindings, texts: keyBindingTexts(latest.current.t) })) });
    // The texts are read through `latest`; keyTextsKey changes with the language.
  }, [keyBindings, keyTextsKey, binding]);

  // Size and wrapping change the height of the lines: the text at the top of the view stays there.
  // Only on a change. A view is created with the values of that moment, and a dispatch here at
  // start-up would put the scroll position back where it was, undoing a reveal() made in onReady
  // (a jump that opens a file).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || Object.is(shown.current.fontSize, fontSize)) return;
    shown.current.fontSize = fontSize;
    view.dispatch({ effects: [compartments.fontSize.reconfigure(fontSizeExtension(fontSize)), view.scrollSnapshot()] });
  }, [fontSize, binding]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || shown.current.lineWrapping === lineWrapping) return;
    shown.current.lineWrapping = lineWrapping;
    view.dispatch({ effects: [compartments.lineWrapping.reconfigure(lineWrappingExtension(lineWrapping)), view.scrollSnapshot()] });
  }, [lineWrapping, binding]);

  // The mode: the text at the top of the view stays there (headings and formulas change the
  // lines' heights). A hidden editor reads no scroll position: its place is kept by keep-place.ts
  // and put back, after the visual mode has built, when it is shown again. Announced on a change.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const now = { mode, math, texts: visualKey };
    // Only on a change: the view was created with the values of that moment.
    if (shown.current.visual.mode === now.mode && shown.current.visual.math === now.math && shown.current.visual.texts === now.texts) return;
    const switched = shown.current.visual.mode !== mode;
    shown.current.visual = now;
    const settings = visualSettings();
    const effects: StateEffect<unknown>[] = [compartments.mode.reconfigure(visualExtension(settings))];
    if (switched && view.scrollDOM.clientHeight > 0) effects.push(view.scrollSnapshot());
    if (switched && view.dom.isConnected) effects.push(EditorView.announce.of(mode === 'visual' ? settings.texts.visualMode : settings.texts.sourceMode));
    view.dispatch({ effects });
    // visualSettings reads the props and the texts through `latest`; visualKey changes with the language.
  }, [mode, math, visualKey, binding]);

  // The project's images (visual/figures.ts): a new function is asked again for every image.
  const images = props.images;
  const shownImages = useRef(images);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || shownImages.current === images) return;
    shownImages.current = images;
    view.dispatch({ effects: compartments.mode.reconfigure(visualExtension(visualSettings())) });
    // visualSettings reads `images` through `latest`.
  }, [images, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.ariaLabel.reconfigure(ariaLabelExtension(ariaLabel)) });
  }, [ariaLabel]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.phrases.reconfigure(phrasesExtension(phrases)) });
  }, [phrases]);

  const shownMenu = menu && menu.source === spelling && !readOnly ? menu : null;
  return (
    <>
      <div
        ref={host}
        data-slot="latex-editor"
        data-theme={theme}
        // Inline size, so the editor fills its parent and scrolls inside even where the
        // page's stylesheet was not built from this file.
        style={HOST_STYLE}
        className={theme === 'dark' ? 'dark' : undefined}
      />
      {shownMenu ? (
        <SpellingMenu
          open={shownMenu.open}
          word={shownMenu.target.word}
          anchor={shownMenu.anchor}
          suggestions={shownMenu.suggestions}
          learnable={shownMenu.learnable}
          texts={spellingMenuTexts(t)}
          onChoose={chooseSuggestion}
          onLearn={() => learnWord(shownMenu.target.word)}
          onClose={closeSpellingMenu}
          finalFocus={() => (closeReason.current === 'outside-press' ? false : (viewRef.current?.contentDOM ?? false))}
        />
      ) : null}
    </>
  );
}
