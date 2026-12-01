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
  reveal(line: number, column?: number, options?: { focus?: boolean }): void;
  showInPdf(): void;
  insert(text: string, opts?: { cursorOffset?: number }): void;
  format(command: FormatCommand): void;
}
export interface LatexEditorProps {
  binding?: Extension;
  initialText?: string;
  diagnostics: readonly EditorDiagnostic[];
  readOnly?: boolean;
  remoteCursors?: RemoteCursorSource;
  theme: 'light' | 'dark';
  ariaLabel: string;
  phrases?: Readonly<Record<string, string>>;
  reviewMarks?: ReviewMarksSource;
  onSelectMark?(id: string): void;
  onAddComment?(range: TextRange): void;
  onShowInPdf?(place: { line: number; column: number }): void;
  testRevealDurationMs?: number;
  completion?: CompletionSource;
  completeWhileTyping?: boolean;
  keyBindings?: KeyBindings;
  fontSize?: number;
  lineWrapping?: boolean;
  spelling?: SpellingSource;
  mode?: EditorMode;
  math?: MathLoader;
  onFormatState?(state: FormatState): void;
  images?: (path: string) => Promise<string | null>;
  onReady?(api: EditorApi): void;
}

const HOST_STYLE = { height: '100%', width: '100%', overflow: 'hidden' } as const;

const AUTHOR = '\u0001a';
const TEXT = '\u0001t';
const INDEX = '\u0001i';
const TOTAL = '\u0001n';

type EditorT = ReturnType<typeof useT<'editor'>>;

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

interface SpellingMenuState {
  open: boolean;
  source: SpellingSource;
  target: SpellingTarget;
  anchor: SpellingAnchor;
  suggestions: readonly string[] | null;
  learnable: boolean;
}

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

export function LatexEditor(props: LatexEditorProps): JSX.Element {
  const { binding, diagnostics, readOnly = false, remoteCursors, theme, ariaLabel, phrases = NO_PHRASES, reviewMarks } = props;
  const { completion, completeWhileTyping = true, keyBindings = 'default', fontSize, lineWrapping = true, spelling, mode = 'source', math } = props;
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const t = useT('editor');
  const templatesKey = JSON.stringify(reviewTemplates(t));
  const keyTextsKey = JSON.stringify(keyBindingTexts(t));
  const visualKey = visualTextsKey(t);
  const commentable = props.onAddComment !== undefined && !readOnly;
  const showsInPdf = props.onShowInPdf !== undefined;
  const latest = useRef({ props, readOnly, remoteCursors, phrases, diagnostics, t, commentable, hasBinding: binding !== undefined });
  const clamped = useRef(false);
  const shown = useRef<{ fontSize: number | undefined; lineWrapping: boolean; visual: { mode: EditorMode; math: MathLoader | undefined; texts: string } }>({
    fontSize: undefined,
    lineWrapping: true,
    visual: { mode: 'source', math: undefined, texts: '' },
  });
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
  const reviewOptions = (): ReviewOptions => ({
    texts: reviewTexts(reviewTemplates(latest.current.t), latest.current.t),
    source: latest.current.props.reviewMarks,
    commentable: latest.current.commentable,
    textFromBinding: latest.current.hasBinding,
    selectMark: (id) => latest.current.props.onSelectMark?.(id),
    addComment: (range) => latest.current.props.onAddComment?.(range),
  });
  const [menu, setMenu] = useState<SpellingMenuState | null>(null);
  const menuRequest = useRef(0);
  const closeReason = useRef('');
  const openMenuRef = useRef<(view: EditorView, source: SpellingSource, request: SpellingMenuRequest) => void>(() => undefined);
  const spellingConfig = (): SpellingConfig | null => {
    const source = latest.current.props.spelling;
    if (!source || latest.current.readOnly) return null;
    return {
      source,
      texts: () => spellingTexts(latest.current.t),
      openMenu: (view, request) => openMenuRef.current(view, source, request),
    };
  };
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
    } catch {}
    forgetMisspelling(view, word);
    announceIn(view, latest.current.t('spelling.learned', { word: shownWord(word) }));
  };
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
  }, [templatesKey, reviewMarks, commentable, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.showInPdf.reconfigure(showInPdfExtension(showInPdf())) });
  }, [showsInPdf, binding]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.spelling.reconfigure(spellingExtension(spellingConfig())) });
  }, [spelling, readOnly, binding]);

  const spellingKey = spelling?.key;
  useEffect(() => {
    viewRef.current?.dispatch({ effects: spellingKeyCheck.of(null) });
  }, [spellingKey]);

  const menuOpen = menu?.open === true;
  useEffect(() => {
    const view = viewRef.current;
    if (!menuOpen || !view) return;
    const close = () => closeSpellingMenu('scroll');
    view.scrollDOM.addEventListener('scroll', close, { passive: true });
    return () => view.scrollDOM.removeEventListener('scroll', close);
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
  }, [keyBindings, keyTextsKey, binding]);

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

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const now = { mode, math, texts: visualKey };
    if (shown.current.visual.mode === now.mode && shown.current.visual.math === now.math && shown.current.visual.texts === now.texts) return;
    const switched = shown.current.visual.mode !== mode;
    shown.current.visual = now;
    const settings = visualSettings();
    const effects: StateEffect<unknown>[] = [compartments.mode.reconfigure(visualExtension(settings))];
    if (switched && view.scrollDOM.clientHeight > 0) effects.push(view.scrollSnapshot());
    if (switched && view.dom.isConnected) effects.push(EditorView.announce.of(mode === 'visual' ? settings.texts.visualMode : settings.texts.sourceMode));
    view.dispatch({ effects });
  }, [mode, math, visualKey, binding]);

  const images = props.images;
  const shownImages = useRef(images);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || shownImages.current === images) return;
    shownImages.current = images;
    view.dispatch({ effects: compartments.mode.reconfigure(visualExtension(visualSettings())) });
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
