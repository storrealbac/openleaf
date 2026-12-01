import type { CompileState } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, Tooltip, TooltipContent, TooltipTrigger, cn } from '@lib/ui';
import { CircleAlert, CircleCheck, CircleDashed, CircleStop, CloudDownload, FileWarning, LoaderCircle, WifiOff } from 'lucide-react';
import type { CompileStats } from './hooks';

function errorCount(state: CompileState): number {
  return state.status === 'done' ? state.diagnostics.filter((d) => d.severity === 'error').length : 0;
}

/** The text of a failed download: a missing part of the app may need the page reloaded, a TeX file never does. */
export function networkErrorKey(state: Extract<CompileState, { status: 'done' }>): 'status.networkError' | 'status.appPartMissing' {
  return state.appPartMissing ? 'status.appPartMissing' : 'status.networkError';
}

/** The short label and icon for a compile state (the PDF pane shows the long text). */
export function useStatusLabel(state: CompileState): { label: string; detail: string | null; tone: 'muted' | 'busy' | 'ok' | 'error' } {
  const t = useT('compile');
  switch (state.status) {
    case 'idle':
      return { label: t('status.idle'), detail: null, tone: 'muted' };
    case 'loading-engine':
      return {
        label: t('pill.loadingEngine'),
        detail: state.totalBytes ? t('status.loadingEngine', { loaded: state.loadedBytes, total: state.totalBytes }) : t('status.loadingEngineUnknownTotal', { loaded: state.loadedBytes }),
        tone: 'busy',
      };
    case 'compiling':
      return { label: t('status.compiling', { pass: state.pass }), detail: null, tone: 'busy' };
    case 'stopped':
      return { label: t('status.stopped'), detail: null, tone: 'muted' };
    case 'done': {
      if (state.outcome === 'ok') return { label: t('status.upToDate'), detail: t('status.details', { duration: state.ms, count: state.passes }), tone: 'ok' };
      if (state.outcome === 'latex-error') {
        const count = errorCount(state);
        return {
          label: count > 0 ? t('status.latexError', { count }) : t('pill.latexError'),
          detail: count > 0 ? null : t('status.latexErrorUnknown'),
          tone: 'error',
        };
      }
      if (state.outcome === 'no-main-file') return { label: t('editor:mainFile.none'), detail: t('status.noMainFile'), tone: 'error' };
      return { label: t('pill.networkError'), detail: t(networkErrorKey(state)), tone: 'error' };
    }
  }
}

function StatusIcon({ state }: { state: CompileState }) {
  const cls = 'size-3.5 shrink-0';
  if (state.status === 'idle') return <CircleDashed className={cls} aria-hidden />;
  if (state.status === 'loading-engine') return <CloudDownload className={cn(cls, 'animate-pulse')} aria-hidden />;
  if (state.status === 'compiling') return <LoaderCircle className={cn(cls, 'animate-spin')} aria-hidden />;
  if (state.status === 'stopped') return <CircleStop className={cls} aria-hidden />;
  if (state.outcome === 'ok') return <CircleCheck className={cls} aria-hidden />;
  if (state.outcome === 'network-error') return <WifiOff className={cls} aria-hidden />;
  if (state.outcome === 'no-main-file') return <FileWarning className={cls} aria-hidden />;
  return <CircleAlert className={cls} aria-hidden />;
}

/**
 * The compile state in the top bar. Click it to open the log. Carries the state
 * in data attributes (`data-status`, `data-outcome`, `data-tree-fetches`,
 * `data-pdf-fresh`, `data-ms`, and `data-compiles`, the compiles finished so far)
 * for the end-to-end tests.
 */
export function CompileStatus({ state, stats, compiles, onClick }: { state: CompileState; stats: CompileStats | null; compiles?: number; onClick(): void }) {
  const t = useT('compile');
  const { label, detail, tone } = useStatusLabel(state);
  const downloads =
    state.status === 'done' && stats !== null
      ? stats.treeFetches === 0
        ? t('status.downloadsNone')
        : t('status.downloads', { count: stats.treeFetches })
      : null;
  const tip = [detail, downloads].filter((x): x is string => x !== null);
  const button = (
    <Button
      variant="ghost"
      size="sm"
      data-slot="compile-status"
      data-status={state.status}
      data-outcome={state.status === 'done' ? state.outcome : undefined}
      data-tree-fetches={state.status === 'done' && stats ? stats.treeFetches : undefined}
      data-pdf-fresh={state.status === 'done' ? String(state.pdfFresh) : undefined}
      data-ms={state.status === 'done' ? Math.round(state.ms) : undefined}
      data-compiles={compiles}
      onClick={onClick}
      className={cn(
        // The text gives way (cut with an ellipsis, down to the icon) before any control is pushed out of the window.
        'max-w-56 min-w-8 shrink-[1000] gap-1.5 px-2 font-normal',
        tone === 'ok' && 'text-muted-foreground',
        tone === 'muted' && 'text-muted-foreground',
        tone === 'error' && 'bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive',
      )}
    >
      <StatusIcon state={state} />
      <span className="truncate">{label}</span>
    </Button>
  );
  return (
    <>
      {tip.length > 0 ? (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipContent className="max-w-72">
            {tip.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
      {/* Announced once per finished or stopped compile, not on every pass. */}
      <span className="sr-only" role="status" aria-live="polite">
        {state.status === 'done' || state.status === 'stopped' ? (
          <>
            <span>{label}</span> {detail ? <span>{detail}</span> : null}
          </>
        ) : null}
      </span>
    </>
  );
}
