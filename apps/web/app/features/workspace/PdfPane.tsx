import type { CompileState } from '@core/application';
import { usePdfViewerLabels } from '@lib/i18n';
import { useAppT } from '../../i18n';
import { PdfViewer } from '@lib/pdf-viewer';
import { Button, Progress } from '@lib/ui';
import type { ReactNode } from 'react';
import { CloudDownload, FileWarning, History, RotateCw, WifiOff } from 'lucide-react';
import { useTheme } from '../../state/theme';

/** The PDF shown for a compile state: the newest one, or the last good one. */
export function pdfOf(state: CompileState): Uint8Array | null {
  if (state.status === 'compiling' || state.status === 'done') return state.pdf;
  return null;
}

/**
 * The PDF preview, with what the PDF alone cannot say: the first engine
 * download, a stale PDF after an error, a missing main file, a network error.
 */
export function PdfPane({
  state,
  pdf,
  onRetry,
  onShowLog,
}: {
  state: CompileState;
  pdf: Uint8Array | null;
  onRetry(): void;
  onShowLog(): void;
}) {
  const t = useAppT('compile');
  const labels = usePdfViewerLabels();
  const theme = useTheme();
  const done = state.status === 'done' ? state : null;
  const stale = done !== null && done.outcome !== 'ok' && pdf !== null;

  return (
    <section aria-label={t('editor:panes.pdf')} className="relative flex h-full min-h-0 flex-col">
      {done?.outcome === 'network-error' ? (
        <Banner tone="error" icon={<WifiOff aria-hidden />}>
          <span className="min-w-0 flex-1">{t('status.networkError')}</span>
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RotateCw aria-hidden />
            {t('status.retry')}
          </Button>
        </Banner>
      ) : null}
      {done?.outcome === 'latex-error' && stale ? (
        <Banner tone="warning" icon={<History aria-hidden />}>
          <span className="min-w-0 flex-1">{t('status.stalePdf')}</span>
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
      <div className={stale ? 'relative min-h-0 flex-1 [&_[data-slot=pdf-scroll]]:opacity-60 [&_[data-slot=pdf-scroll]]:saturate-50' : 'relative min-h-0 flex-1'} data-stale={stale || undefined}>
        <PdfViewer pdf={pdf} theme={theme} labels={labels} />
        {state.status === 'loading-engine' && pdf === null ? <EngineDownload loaded={state.loadedBytes} total={state.totalBytes} /> : null}
      </div>
    </section>
  );
}

function Banner({ tone, icon, children }: { tone: 'error' | 'warning'; icon: ReactNode; children: ReactNode }) {
  return (
    <div
      data-slot="pdf-banner"
      data-tone={tone}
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
  const t = useAppT('compile');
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
