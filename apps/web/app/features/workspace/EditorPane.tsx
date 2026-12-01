import type { Diagnostic, TextRange } from '@core/domain';
import type { DocEntry, ProjectSession } from '@core/application';
import { editorBinding, remoteCursorSource, reviewMarksSource } from '@lib/collab-yjs';
import { LatexEditor, showInPdfKey, type EditorApi, type EditorDiagnostic, type EditorMode, type FormatCommand, type RemoteCursorSource, type ReviewMarksSource } from '@lib/editor';
import { useCodemirrorPhrases, useT } from '@lib/i18n';
import { Button, Tooltip, TooltipContent, TooltipTrigger, cn } from '@lib/ui';
import { ArrowRightToLine, FileQuestion, FileText, ImageIcon, Sigma, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';

type Extension = ReturnType<typeof editorBinding>;
import { useWorkspaceStore } from '../../state/workspace';
import { useTheme } from '../../state/theme';
import { useDiagnosticMessage } from '../compile-log/messages';
import { LinkedFileBar } from '../references/LinkedFileBar';
import { useFileLinks } from '../references/model';
import type { ReviewSelection } from '../review/model';
import { TrackingIndicator } from '../review/TrackingIndicator';
import { LocateNotice, type LocateNoticeState } from '../compile-tools/LocateNotice';
import type { ProjectCompletion } from '../editor-aids/completion';
import { DEFAULT_EDITOR_SETTINGS, type EditorSettings } from '../editor-aids/settings';
import type { SymbolPaletteBlock } from '../editor-aids/SymbolPalette';
// The symbol palette and the formatting toolbar load when first shown (apps/web/CODE-SPLITTING.md).
import { FormatToolbar, InsertFigureDialog, InsertTableDialog, SymbolPalette, retrySpelling, settingsPart, symbolsPart } from '../../lazy/workspace';
import type { SymbolEntry } from '../editor-aids/symbols';
import { isLatexPath } from '../spelling/language';
import type { ProjectSpellingSource } from '../spelling/source';
import { SpellingNote } from '../spelling/SpellingNote';
import { canBeVisual } from '../visual/commands';
import { FormatStates, useFormatState } from '../visual/format-state';
import { ProjectImages } from '../visual/images';
import { dialogOver, insertDialogOf, shownFileOf, useInsertDialog } from '../visual/insert-dialog';
import type { Insertion } from '../visual/insert-latex';
import { appMath, useMathLoader, type MathLoading } from '../visual/math';
import { MathNote } from '../visual/MathNote';
import { ModeSwitch } from '../visual/ModeSwitch';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** The "show in PDF" shortcut as the keyboard shows it, and for aria-keyshortcuts. */
export const SHOW_IN_PDF_SHORTCUT = {
  label: isMac ? '⌘⌥↩' : 'Ctrl+Alt+Enter',
  aria: isMac ? 'Meta+Alt+Enter' : 'Control+Alt+Enter',
  key: showInPdfKey,
};

/** What the editors need for comments and track changes. */
export interface EditorReview {
  /** The panel's selection: the marks each editor draws come through it (the selected one active). */
  selection: ReviewSelection;
  /** The name tracked edits are recorded under: the one the session writes under. */
  author(): string;
  /** The time a tracked edit gets. */
  now(): number;
}

/**
 * One binding and one editor per open text file. A binding follows the file's
 * text, not its path, so a rename keeps the editor (and its undo history); the
 * cache entry moves with the path. A removed file's binding is dropped: its
 * editor stops accepting input and is closed. When the record at a path is no
 * longer the one an entry is bound to (the file was deleted and made again, a
 * history restore replaced it, another copy renamed it away and made a new one,
 * or a record made apart on another copy took the path), entry() binds a new
 * editor to the record there now, with a new key. With `live`, each editor also shows
 * other people's cursors in its file (the binding publishes this user's). With
 * `review`, the binding records tracked edits under the session's author while
 * the project's switch is on, and the editor draws the file's comments and
 * suggestions.
 */
export class EditorRegistry {
  private next = 1;
  private readonly entries = new Map<
    string,
    {
      key: number;
      /** The id of the file record the binding edits (ProjectDocument.fileIds). */
      file: string | undefined;
      binding: Extension;
      cursors: RemoteCursorSource | undefined;
      marks: ReviewMarksSource | undefined;
      api: EditorApi | null;
    }
  >();

  constructor(
    private readonly session: ProjectSession,
    private readonly live = false,
    private readonly review: EditorReview | null = null,
  ) {}

  entry(path: string) {
    const document = this.session.document;
    const file = document.fileIds().get(path);
    let entry = this.entries.get(path);
    if (!entry || entry.file !== file) {
      const review = this.review;
      entry = {
        key: this.next++,
        file,
        binding: review ? editorBinding(document, path, { author: () => review.author(), now: () => review.now() }) : editorBinding(document, path),
        cursors: this.live ? remoteCursorSource(document, path) : undefined,
        marks: review ? review.selection.marks(reviewMarksSource(document, path)) : undefined,
        api: null,
      };
      this.entries.set(path, entry);
    }
    return entry;
  }

  setApi(path: string, api: EditorApi): void {
    const entry = this.entries.get(path);
    if (entry) entry.api = api;
  }

  api(path: string): EditorApi | null {
    return this.entries.get(path)?.api ?? null;
  }

  renamed(from: string, to: string): void {
    for (const [path, entry] of [...this.entries]) {
      if (path === from || path.startsWith(`${from}/`)) {
        this.entries.delete(path);
        this.entries.set(to + path.slice(from.length), entry);
      }
    }
  }

  drop(paths: Iterable<string>): void {
    for (const path of paths) this.entries.delete(path);
  }
}

const IMAGE = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;

const NONE: readonly EditorDiagnostic[] = [];
const noSubscription = () => () => undefined;
const noKey = () => '';

/** Diagnostics with a line, grouped by file, for the editors' gutters. */
export function diagnosticsByFile(
  diagnostics: readonly Diagnostic[],
  message: (d: Diagnostic) => string = (d) => d.message,
): ReadonlyMap<string, readonly EditorDiagnostic[]> {
  const out = new Map<string, EditorDiagnostic[]>();
  for (const d of diagnostics) {
    if (d.file === null || d.line === null) continue;
    const list = out.get(d.file) ?? [];
    list.push({ line: d.line, severity: d.severity, message: message(d) });
    out.set(d.file, list);
  }
  return out;
}

export function EditorPane({
  session,
  registry,
  files,
  diagnostics,
  readOnly = false,
  tracking = false,
  onTurnOffTracking,
  onSelectMark,
  onAddComment,
  onShowInPdf,
  notice = null,
  editorSettings = DEFAULT_EDITOR_SETTINGS,
  completion,
  symbolsOpen = false,
  onSymbolsOpenChange,
  onOpenSettings,
  spelling,
  onEditorModeChange,
  math = appMath,
}: {
  session: ProjectSession;
  registry: EditorRegistry;
  files: ReadonlyMap<string, DocEntry>;
  diagnostics: readonly Diagnostic[];
  /** A viewer's editors: live changes and cursors still show, nothing can be typed. */
  readOnly?: boolean;
  /** The project's track changes switch is on: said above the editor. */
  tracking?: boolean;
  /** Turns the switch off (editors); absent for a viewer. */
  onTurnOffTracking?: () => void;
  /** A comment or suggestion was clicked or reached by keyboard in an editor. */
  onSelectMark?(id: string): void;
  /** Comment on the selection of the file at `path` (editors). */
  onAddComment?(path: string, range: TextRange): void;
  /** "Show in PDF" from the file at `path` (its shortcut, or the control above the editor); for viewers and linked files too: it edits nothing. */
  onShowInPdf?(path: string, place: { line: number; column: number }): void;
  /** A quiet note on a jump that found nothing (shown when it is the editor's). */
  notice?: LocateNoticeState | null;
  /** This device's editor settings (editor-aids/settings.ts), applied to every open editor in place. */
  editorSettings?: EditorSettings;
  /** Labels, citations and files of the project, for every editor (each gets its own view). */
  completion?: ProjectCompletion;
  /** The symbol palette is shown below the editor. */
  symbolsOpen?: boolean;
  /** Shows or hides it; without it there is no control for it (a viewer). */
  onSymbolsOpenChange?(open: boolean): void;
  /** Opens the editor settings. */
  onOpenSettings?(): void;
  /** The project's spell check, for every editor of a LaTeX file that can be edited; absent while this device's switch is off. */
  spelling?: ProjectSpellingSource;
  /** Code or visual editing (M4h; `editorSettings.mode` is the choice): without it there is no switch. */
  onEditorModeChange?(mode: EditorMode): void;
  /** The formula typesetter, for every editor in visual mode (features/visual/math.ts). */
  math?: MathLoading;
}) {
  const t = useT('editor');
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const active = useWorkspaceStore((s) => s.active);
  const open = useWorkspaceStore((s) => s.open);
  const closeFile = useWorkspaceStore((s) => s.closeFile);
  const theme = useTheme();
  const phrases = useCodemirrorPhrases();
  const activeEntry = active === null ? undefined : files.get(active);
  const textFiles = openFiles.filter((p) => files.get(p)?.kind === 'text');
  const message = useDiagnosticMessage();
  const byFile = useMemo(() => diagnosticsByFile(diagnostics, message), [diagnostics, message]);
  // A file linked to Zotero is replaced as a whole on refresh: read-only while linked, for everyone.
  const links = useFileLinks(session);
  const activeLink = active !== null && activeEntry?.kind === 'text' ? links.get(active) : undefined;
  // The symbol palette inserts at the shown editor's cursor, then gives that editor the focus back.
  const symbolsBlocked: SymbolPaletteBlock | null = readOnly ? 'viewer' : activeEntry?.kind !== 'text' || active === null ? 'noFile' : activeLink ? 'linked' : null;
  const insertSymbol = (symbol: SymbolEntry) => {
    const api = active === null ? null : registry.api(active);
    if (!api || symbolsBlocked) return;
    api.insert(symbol.insert, symbol.cursorOffset === undefined ? undefined : { cursorOffset: symbol.cursorOffset });
    api.focus();
  };
  // Drawn again when the spell check's key changes, so each editor reads the new key (the source stays the same object).
  useSyncExternalStore(spelling?.subscribe ?? noSubscription, spelling?.getKey ?? noKey);
  const checked = (path: string) => spelling !== undefined && !readOnly && isLatexPath(path) && !links.has(path);
  // Visual mode (M4h): the device's mode for LaTeX files (others stay in code), the shared typesetter,
  // the project's images, and the state at each editor's cursor for the formatting toolbar.
  const modeOf = (path: string): EditorMode => (canBeVisual(path) ? editorSettings.mode : 'source');
  const mathLoader = useMathLoader(math);
  const [formatStates] = useState(() => new FormatStates());
  const images = useMemo(() => new ProjectImages({ listFiles: () => session.document.listFiles(), readBinary: (path) => session.readBinary(path) }), [session]);
  useEffect(() => images.update(files), [images, files]);
  useEffect(() => () => images.dispose(), [images]);
  const imagesLoader = useSyncExternalStore(images.subscribe, images.get, images.get);
  const activeIsLatex = active !== null && activeEntry?.kind === 'text' && canBeVisual(active);
  const formatState = useFormatState(formatStates, activeIsLatex ? active : null);
  const formattable = activeIsLatex && !readOnly && !activeLink;
  const format = (command: FormatCommand) => {
    const api = active === null ? null : registry.api(active);
    if (!api) return;
    api.format(command);
    api.focus();
  };
  // Insert figure and insert table: opened by the toolbar or the command palette; they insert at the shown
  // editor's cursor, and the text takes the focus back when they close.
  const shownFile = shownFileOf(session.document, files, active, { readOnly, linked: activeLink !== undefined });
  const shownId = shownFile?.id ?? null;
  const shownEditable = shownFile?.editable === true;
  const insertOpen = useInsertDialog((s) => dialogOver(s, shownFile));
  const showInsert = useInsertDialog((s) => s.show);
  const closeInsert = useInsertDialog((s) => s.close);
  const fileShown = useInsertDialog((s) => s.fileShown);
  useLayoutEffect(() => fileShown(shownId === null ? null : { id: shownId, editable: shownEditable }), [fileShown, shownId, shownEditable]);
  useEffect(() => () => fileShown(null), [fileShown]);
  const insertBlock = (insertion: Insertion) => {
    const api = active === null ? null : registry.api(active);
    api?.insert(insertion.text, { cursorOffset: insertion.cursorOffset });
  };
  const insertClosed = () => {
    closeInsert();
    if (active !== null) registry.api(active)?.focus();
  };
  const closeSymbols = () => {
    onSymbolsOpenChange?.(false);
    if (active !== null) registry.api(active)?.focus();
  };

  return (
    <section aria-label={t('panes.source')} className="flex h-full min-h-0 flex-col bg-background">
      {textFiles.length > 0 || activeEntry?.kind === 'binary' ? (
        <div role="group" aria-label={t('panes.source')} className="flex h-9 shrink-0 items-end gap-px overflow-x-auto border-b bg-muted/30 px-1">
          {[...textFiles, ...(activeEntry?.kind === 'binary' && active ? [active] : [])].map((path) => {
            const selected = path === active;
            const name = path.split('/').pop() ?? path;
            return (
              <div
                key={path}
                className={cn(
                  'group flex h-8 max-w-48 shrink-0 items-center gap-1 rounded-t-md border border-b-0 px-2 text-xs',
                  selected ? 'border-border bg-background text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <button
                  type="button"
                  aria-current={selected}
                  title={path}
                  className="flex min-w-0 items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => {
                    open(path, files.get(path)?.kind === 'text');
                    registry.api(path)?.focus();
                  }}
                >
                  {files.get(path)?.kind === 'binary' ? <ImageIcon className="size-3.5 shrink-0" aria-hidden /> : <FileText className="size-3.5 shrink-0" aria-hidden />}
                  <span className="truncate">{name}</span>
                </button>
                {files.get(path)?.kind === 'text' ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="size-5 opacity-60 group-hover:opacity-100"
                    aria-label={t('common:actions.close')}
                    title={t('common:actions.close')}
                    onClick={() => closeFile(path)}
                  >
                    <X aria-hidden />
                  </Button>
                ) : null}
              </div>
            );
          })}
          <span aria-hidden className="ms-auto" />
          {onEditorModeChange && activeEntry?.kind === 'text' && active !== null ? (
            <ModeSwitch mode={editorSettings.mode} onChange={onEditorModeChange} unavailable={!canBeVisual(active)} />
          ) : null}
          {onSymbolsOpenChange && activeEntry?.kind === 'text' ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant={symbolsOpen ? 'secondary' : 'ghost'}
                    size="icon-xs"
                    data-slot="symbols-open"
                    aria-label={t('editorAids.symbols.open')}
                    aria-pressed={symbolsOpen}
                    className="mb-1.5 shrink-0 self-end"
                    onPointerEnter={symbolsPart.preload}
                    onFocus={symbolsPart.preload}
                    onClick={() => (symbolsOpen ? closeSymbols() : onSymbolsOpenChange(true))}
                  />
                }
              >
                <Sigma aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{t('editorAids.symbols.open')}</TooltipContent>
            </Tooltip>
          ) : null}
          {onOpenSettings ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    data-slot="editor-settings-open"
                    aria-label={t('editorAids.settings.open')}
                    className="mb-1.5 shrink-0 self-end"
                    onPointerEnter={settingsPart.preload}
                    onFocus={settingsPart.preload}
                    onClick={onOpenSettings}
                  />
                }
              >
                <SlidersHorizontal aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{t('editorAids.settings.open')}</TooltipContent>
            </Tooltip>
          ) : null}
          {activeEntry?.kind === 'text' && activeEntry.encoding !== 'utf-8' ? (
            <span
              data-slot="file-encoding"
              data-encoding={activeEntry.encoding}
              title={t('encoding.hint')}
              className="mb-1.5 shrink-0 self-end rounded-sm border px-1.5 py-0.5 text-[11px] leading-none text-muted-foreground"
            >
              {t(`encoding.${activeEntry.encoding}`)}
            </span>
          ) : null}
          {onShowInPdf && activeEntry?.kind === 'text' && active ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    data-slot="show-in-pdf"
                    aria-label={t('compileTools.showInPdf')}
                    aria-keyshortcuts={SHOW_IN_PDF_SHORTCUT.aria}
                    className="mb-1.5 shrink-0 self-end"
                    // Keep the editor's focus and cursor: the jump goes from the cursor, and the focus stays in the source.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => registry.api(active)?.showInPdf()}
                  />
                }
              >
                <ArrowRightToLine aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{t('compileTools.showInPdfHint', { shortcut: SHOW_IN_PDF_SHORTCUT.label })}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      ) : null}
      {activeLink && active !== null ? <LinkedFileBar key={active} session={session} path={active} link={activeLink} readOnly={readOnly} /> : null}
      {tracking && activeEntry?.kind === 'text' ? <TrackingIndicator onTurnOff={readOnly ? null : (onTurnOffTracking ?? null)} /> : null}
      {formattable ? (
        <FormatToolbar
          state={formatState}
          onFormat={format}
          onInsert={(command) => showInsert(insertDialogOf(command))}
          onFocusText={() => (active === null ? undefined : registry.api(active)?.focus())}
          keyBindings={editorSettings.keyBindings}
        />
      ) : null}
      <div className="relative min-h-0 flex-1">
        {textFiles.map((path) => {
          const entry = registry.entry(path);
          return (
            <div key={entry.key} className="absolute inset-0" hidden={path !== active} data-editor-path={path}>
              <LatexEditor
                binding={entry.binding}
                remoteCursors={entry.cursors}
                reviewMarks={entry.marks}
                onSelectMark={onSelectMark}
                onAddComment={onAddComment && !readOnly ? (range) => onAddComment(path, range) : undefined}
                onShowInPdf={onShowInPdf ? (place) => onShowInPdf(path, place) : undefined}
                readOnly={readOnly || links.has(path)}
                diagnostics={byFile.get(path) ?? NONE}
                theme={theme}
                ariaLabel={t('source.labelWithFile', { path })}
                phrases={phrases}
                completion={completion?.forFile(path)}
                completeWhileTyping={editorSettings.completion}
                keyBindings={editorSettings.keyBindings}
                fontSize={editorSettings.fontSize}
                lineWrapping={editorSettings.lineWrapping}
                spelling={checked(path) ? spelling : undefined}
                mode={modeOf(path)}
                math={mathLoader}
                images={imagesLoader}
                onFormatState={(state) => formatStates.report(path, state)}
                onReady={(api) => registry.setApi(path, api)}
              />
            </div>
          );
        })}
        {activeEntry?.kind === 'binary' && active ? <BinaryPreview session={session} path={active} size={activeEntry.size} hash={activeEntry.hash} /> : null}
        {activeEntry === undefined ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
            <FileText className="size-6 opacity-60" aria-hidden />
            {t('files:preview.noSelection')}
          </div>
        ) : null}
        <LocateNotice notice={notice?.where === 'editor' ? notice : null} />
        <MathNote math={math} active={activeIsLatex && editorSettings.mode === 'visual'} />
        <SpellingNote spelling={session.spelling} active={active !== null && activeEntry?.kind === 'text' && checked(active)} onRetry={() => retrySpelling(session)} />
      </div>
      {insertOpen === 'figure' ? (
        <InsertFigureDialog session={session} files={files} imageUrl={(path) => images.urlFor(path)} blocked={!shownEditable} onInsert={insertBlock} onClosed={insertClosed} />
      ) : null}
      {insertOpen === 'table' ? <InsertTableDialog session={session} files={files} blocked={!shownEditable} onInsert={insertBlock} onClosed={insertClosed} /> : null}
      {symbolsOpen ? <SymbolPalette onInsert={insertSymbol} onClose={closeSymbols} blocked={symbolsBlocked} /> : null}
    </section>
  );
}

function BinaryPreview({ session, path, size, hash }: { session: ProjectSession; path: string; size: number; hash: string }) {
  const t = useT('files');
  const isImage = IMAGE.test(path);
  const bytes = useMemo(() => {
    try {
      return session.readBinary(path);
    } catch {
      return null;
    }
    // The hash identifies the content; a new upload under the same path changes it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, path, hash]);
  const url = useMemo(() => {
    if (!isImage || !bytes) return null;
    const type = /\.svg$/i.test(path) ? 'image/svg+xml' : '';
    return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], type ? { type } : {}));
  }, [bytes, isImage, path]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-auto bg-muted/30 p-6 text-center">
      {isImage && url ? (
        <img src={url} alt={t('preview.imageAlt', { path })} className="max-h-[80%] max-w-full rounded-md border bg-[repeating-conic-gradient(var(--muted)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] object-contain shadow-sm" />
      ) : (
        <FileQuestion className="size-8 text-muted-foreground" aria-hidden />
      )}
      <p className="max-w-sm text-sm text-muted-foreground">
        {t('preview.binary', { path, size })}
      </p>
    </div>
  );
}
