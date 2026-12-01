import type { CompileChoices, CompileState } from '@core/application';
import { usePdfViewerLabels, useT } from '@lib/i18n';
import type { PdfHighlight } from '@lib/pdf-viewer';
// PDF.js loads when a PDF is to be shown (apps/web/CODE-SPLITTING.md).
import { PdfViewer } from '../../lazy/pdf-viewer';
import { Button, Progress } from '@lib/ui';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, CloudDownload, FileWarning, History, ImageOff, OctagonPause, RotateCw, WifiOff } from 'lucide-react';
import { useTheme } from '../../state/theme';
import { DEFAULT_CHOICES } from '../compile-tools/CompileChoicesMenu';
import { LocateNotice, type LocateNoticeState } from '../compile-tools/LocateNotice';
import { networkErrorKey } from './CompileStatus';

/** The PDF shown for a compile state: the newest one, or the last good one. */
export function pdfOf(state: CompileState): Uint8Array | null {
  if (state.status === 'compiling' || state.status === 'stopped' || state.status === 'done') return state.pdf;
  return null;
}

/**
 * What the PDF shown is: `fresh` written by the last compile, `errors` written
 * by it with errors TeX went on past, `kept` the last one shown, kept because
 * the last compile was stopped or did not end with one (an older compile's, or a pass
 * of the last compile shown while it ran: never an older one than that), `none` no
 * PDF; `pending` while a compile runs or before.
 */
export function pdfKind(state: CompileState, pdf: Uint8Array | null): 'none' | 'pending' | 'fresh' | 'errors' | 'kept' {
  if (pdf === null) return 'none';
  if (state.status === 'stopped') return 'kept';
  if (state.status !== 'done') return 'pending';
  if (!state.pdfFresh) return 'kept';
  return state.outcome === 'ok' ? 'fresh' : 'errors';
}

/**
 * The PDF preview, with what the PDF alone cannot say: the first engine
 * download, a kept PDF after a compile that made none (greyed, and said), a
 * fresh PDF with errors (said, with how many, not greyed), a missing main file,
 * a network error, the compile choices that are not the default (in words), and
 * a quiet note when a jump found nothing. Source and PDF: `highlight` marks a
 * located box; `onLocate` asks where a place comes from.
 */
export function PdfPane({
  state,
  pdf,
  onRetry,
  onShowLog,
  choices = DEFAULT_CHOICES,
  onChoicesChange,
  highlight = null,
  onLocate,
  locateReady = false,
  notice = null,
}: {
  state: CompileState;
  pdf: Uint8Array | null;
  onRetry(): void;
  onShowLog(): void;
  choices?: CompileChoices;
  onChoicesChange?(patch: Partial<CompileChoices>): void;
  highlight?: PdfHighlight | null;
  onLocate?(p: { page: number; x: number; y: number }): void;
  /** The shown PDF's SyncTeX data is read (for the end-to-end tests: `data-locate`). */
  locateReady?: boolean;
  notice?: LocateNoticeState | null;
}) {
  const t = useT('compile');
  const base = usePdfViewerLabels();
  const { t: tPdf } = useTranslation('editor');
  const labels = useMemo(
    () => ({
      ...base,
      pages: tPdf('compileTools.pdf.pages'),
      locate: tPdf('compileTools.pdf.locate'),
      highlighted: (page: number) => tPdf('compileTools.pdf.highlighted', { page }),
    }),
    [base, tPdf],
  );
  const theme = useTheme();
  const done = state.status === 'done' ? state : null;
  const kind = pdfKind(state, pdf);
  const stale = kind === 'kept' && done !== null && done.outcome !== 'ok';
  const errors = done ? done.diagnostics.filter((d) => d.severity === 'error').length : 0;

  return (
    <section
      aria-label={t('editor:panes.pdf')}
      className="relative flex h-full min-h-0 flex-col"
      data-slot="pdf-pane"
      data-pdf={kind}
      data-locate={locateReady ? 'ready' : 'none'}
    >
      {done?.outcome === 'network-error' ? (
        <Banner tone="error" icon={<WifiOff aria-hidden />}>
          <span className="min-w-0 flex-1">{t(networkErrorKey(done))}</span>
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RotateCw aria-hidden />
            {t('status.retry')}
          </Button>
        </Banner>
      ) : null}
      {done?.outcome === 'latex-error' && kind === 'kept' ? (
        <Banner tone="warning" kind="kept" icon={<History aria-hidden />}>
          <span className="min-w-0 flex-1">{t('status.stalePdf')}</span>
          <Button size="sm" variant="ghost" onClick={onShowLog}>
            {t('log.show')}
          </Button>
        </Banner>
      ) : null}
      {kind === 'errors' ? (
        <Banner tone="warning" kind="errors" icon={<CircleAlert aria-hidden />}>
          <span className="min-w-0 flex-1">{errors > 0 ? t('editor:compileTools.banner.errors', { count: errors }) : t('editor:compileTools.banner.errorsUnknown')}</span>
          <Button size="sm" variant="ghost" onClick={onShowLog}>
            {t('log.show')}
          </Button>
        </Banner>
      ) : null}
      {done?.outcome === 'no-main-file' ? (
        <Banner tone="warning" icon={<FileWarning aria-hidden />}>
          <span className="min-w-0 flex-1">{t('status.noMainFile')}</span>
        </Banner>
      ) : null}
      <ChoicesNote choices={choices} onChange={onChoicesChange} />
      <div className={stale ? 'relative min-h-0 flex-1 [&_[data-slot=pdf-scroll]]:opacity-60 [&_[data-slot=pdf-scroll]]:saturate-50' : 'relative min-h-0 flex-1'} data-stale={stale || undefined}>
        <PdfViewer
          pdf={pdf}
          theme={theme}
          labels={labels}
          highlight={highlight}
          preload={state.status === 'compiling'}
          {...(onLocate ? { onLocate } : {})}
        />
        {state.status === 'loading-engine' && pdf === null ? <EngineDownload loaded={state.loadedBytes} total={state.totalBytes} /> : null}
        <LocateNotice notice={notice?.where === 'pdf' ? notice : null} />
      </div>
    </section>
  );
}

/** The compile choices that are not the default, in words, each with a way to turn it off. */
function ChoicesNote({ choices, onChange }: { choices: CompileChoices; onChange: ((patch: Partial<CompileChoices>) => void) | undefined }) {
  const t = useT('editor');
  if (!choices.draft && !choices.stopOnFirstError) return null;
  return (
    <div data-slot="compile-choices-note" className="flex shrink-0 flex-col border-b bg-secondary text-sm text-secondary-foreground">
      {choices.draft ? (
        <ChoiceLine icon={<ImageOff aria-hidden />} text={t('compileTools.choices.noteDraft')} kind="draft">
          {onChange ? (
            <Button size="xs" variant="ghost" aria-label={t('compileTools.choices.turnOffDraft')} onClick={() => onChange({ draft: false })}>
              {t('compileTools.choices.turnOff')}
            </Button>
          ) : null}
        </ChoiceLine>
      ) : null}
      {choices.stopOnFirstError ? (
        <ChoiceLine icon={<OctagonPause aria-hidden />} text={t('compileTools.choices.noteStop')} kind="stop">
          {onChange ? (
            <Button size="xs" variant="ghost" aria-label={t('compileTools.choices.turnOffStop')} onClick={() => onChange({ stopOnFirstError: false })}>
              {t('compileTools.choices.turnOff')}
            </Button>
          ) : null}
        </ChoiceLine>
      ) : null}
    </div>
  );
}

function ChoiceLine({ icon, text, kind, children }: { icon: ReactNode; text: string; kind: string; children: ReactNode }) {
  return (
    <p data-choice={kind} className="flex items-center gap-2 px-3 py-1 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
      {icon}
      <span className="min-w-0 flex-1 font-medium">{text}</span>
      {children}
    </p>
  );
}

function Banner({ tone, kind, icon, children }: { tone: 'error' | 'warning'; kind?: string; icon: ReactNode; children: ReactNode }) {
  return (
    <div
      data-slot="pdf-banner"
      data-tone={tone}
      data-kind={kind}
      className={
        tone === 'error'
          ? 'flex shrink-0 items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-sm text-destructive [&>svg]:size-4 [&>svg]:shrink-0'
          : 'flex shrink-0 items-center gap-2 border-b bg-secondary px-3 py-1.5 text-sm text-secondary-foreground [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground'
      }
    >
      {icon}
      {children}
    </div>
  );
}

function EngineDownload({ loaded, total }: { loaded: number; total: number | null }) {
  const t = useT('compile');
  const percent = total ? Math.min(100, Math.round((loaded / total) * 100)) : null;
  return (
    <div className="absolute inset-x-0 top-10 bottom-0 flex items-center justify-center bg-muted p-6">
      <div className="flex w-full max-w-sm flex-col gap-3 rounded-xl border bg-background p-5 shadow-sm">
        <div className="flex items-center gap-2 text-sm font-medium">
          <CloudDownload className="size-4 text-primary" aria-hidden />
          {total ? t('status.loadingEngine', { loaded, total }) : t('status.loadingEngineUnknownTotal', { loaded })}
        </div>
        <Progress value={percent} aria-label={t('pill.loadingEngine')} />
        <p className="text-xs text-muted-foreground">{t('status.loadingEngineHint')}</p>
      </div>
    </div>
  );
}
