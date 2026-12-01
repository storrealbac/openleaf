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
export const SHOW_IN_PDF_SHORTCUT = {
  label: isMac ? '⌘⌥↩' : 'Ctrl+Alt+Enter',
  aria: isMac ? 'Meta+Alt+Enter' : 'Control+Alt+Enter',
  key: showInPdfKey,
};

export interface EditorReview {
  selection: ReviewSelection;
  author(): string;
  now(): number;
}

export class EditorRegistry {
  private next = 1;
  private readonly entries = new Map<
    string,
    {
      key: number;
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
  readOnly?: boolean;
  tracking?: boolean;
  onTurnOffTracking?: () => void;
  onSelectMark?(id: string): void;
  onAddComment?(path: string, range: TextRange): void;
  onShowInPdf?(path: string, place: { line: number; column: number }): void;
  notice?: LocateNoticeState | null;
  editorSettings?: EditorSettings;
  completion?: ProjectCompletion;
  symbolsOpen?: boolean;
  onSymbolsOpenChange?(open: boolean): void;
  onOpenSettings?(): void;
  spelling?: ProjectSpellingSource;
  onEditorModeChange?(mode: EditorMode): void;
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
  const links = useFileLinks(session);
  const activeLink = active !== null && activeEntry?.kind === 'text' ? links.get(active) : undefined;
  const symbolsBlocked: SymbolPaletteBlock | null = readOnly ? 'viewer' : activeEntry?.kind !== 'text' || active === null ? 'noFile' : activeLink ? 'linked' : null;
  const insertSymbol = (symbol: SymbolEntry) => {
    const api = active === null ? null : registry.api(active);
    if (!api || symbolsBlocked) return;
    api.insert(symbol.insert, symbol.cursorOffset === undefined ? undefined : { cursorOffset: symbol.cursorOffset });
    api.focus();
  };
  useSyncExternalStore(spelling?.subscribe ?? noSubscription, spelling?.getKey ?? noKey);
  const checked = (path: string) => spelling !== undefined && !readOnly && isLatexPath(path) && !links.has(path);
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
