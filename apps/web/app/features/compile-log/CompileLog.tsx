import type { Diagnostic } from '@core/domain';
import { useT } from '@lib/i18n';
import { Badge, Button, Tabs, TabsContent, TabsList, TabsTrigger, cn } from '@lib/ui';
import { ChevronDown, ChevronUp, CircleAlert, Copy, Info, TriangleAlert } from 'lucide-react';
import { useMemo } from 'react';
import { toast } from 'sonner';
import type { LogTab } from '../../state/workspace';
import { useDiagnosticMessage } from './messages';

export interface CompileLogProps {
  /** The latest finished compile's diagnostics and raw log; null before the first. */
  diagnostics: readonly Diagnostic[] | null;
  log: string | null;
  open: boolean;
  tab: LogTab;
  onOpenChange(open: boolean): void;
  onTabChange(tab: LogTab): void;
  /** Jump to a diagnostic's file and line. */
  onJump(diagnostic: Diagnostic): void;
}

const ORDER = { error: 0, warning: 1, info: 2 } as const;

function SeverityIcon({ severity, className }: { severity: Diagnostic['severity']; className?: string }) {
  if (severity === 'error') return <CircleAlert className={cn('text-destructive', className)} aria-hidden />;
  if (severity === 'warning') return <TriangleAlert className={cn('text-foreground/70', className)} aria-hidden />;
  return <Info className={cn('text-muted-foreground', className)} aria-hidden />;
}

/** The log panel under the editor: diagnostics (click one to jump to it) and the raw log. */
export function CompileLog({ diagnostics, log, open, tab, onOpenChange, onTabChange, onJump }: CompileLogProps) {
  const t = useT('compile');
  const sorted = useMemo(
    () => [...(diagnostics ?? [])].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]),
    [diagnostics],
  );
  const counts = useMemo(() => {
    const c = { error: 0, warning: 0, info: 0 };
    for (const d of diagnostics ?? []) c[d.severity]++;
    return c;
  }, [diagnostics]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(log ?? '');
      toast.success(t('log.copied'));
    } catch {
      toast.error(t('common:errors.unexpected'));
    }
  };

  return (
    <section aria-label={t('log.title')} className="flex h-full min-h-0 flex-col border-t bg-background" data-slot="compile-log">
      <div className="flex h-9 shrink-0 items-center gap-2 px-2">
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5 px-1.5"
          aria-expanded={open}
          aria-controls="compile-log-body"
          onClick={() => onOpenChange(!open)}
          title={open ? t('log.hide') : t('log.show')}
        >
          {open ? <ChevronDown aria-hidden /> : <ChevronUp aria-hidden />}
          <span className="font-medium">{t('log.title')}</span>
          <span className="sr-only">{open ? t('log.hide') : t('log.show')}</span>
        </Button>
        <div className="flex min-w-0 items-center gap-1 overflow-hidden" aria-live="polite">
          {diagnostics !== null ? (
            <>
              <Badge variant={counts.error > 0 ? 'destructive' : 'secondary'} className="gap-1">
                <CircleAlert className="size-3" aria-hidden />
                {t('log.summary.errors', { count: counts.error })}
              </Badge>
              <Badge variant="secondary" className="gap-1">
                <TriangleAlert className="size-3" aria-hidden />
                {t('log.summary.warnings', { count: counts.warning })}
              </Badge>
            </>
          ) : null}
        </div>
        <div className="ms-auto flex items-center">
          {open ? (
            <Button variant="ghost" size="icon-sm" aria-label={t('log.copy')} title={t('log.copy')} disabled={!log} onClick={() => void copy()}>
              <Copy aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>
      {open ? (
        <Tabs
          id="compile-log-body"
          value={tab}
          onValueChange={(value: unknown) => onTabChange(value === 'raw' ? 'raw' : 'diagnostics')}
          className="min-h-0 flex-1 gap-0"
        >
          <TabsList variant="line" className="h-8 shrink-0 px-2">
            <TabsTrigger value="diagnostics" className="text-xs">
              {t('log.tabs.diagnostics')}
            </TabsTrigger>
            <TabsTrigger value="raw" className="text-xs">
              {t('log.tabs.raw')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="diagnostics" className="min-h-0 overflow-auto">
            {diagnostics === null ? (
              <p className="px-3 py-3 text-sm text-muted-foreground">{t('log.noLog')}</p>
            ) : sorted.length === 0 ? (
              <p className="px-3 py-3 text-sm text-muted-foreground">{t('log.empty')}</p>
            ) : (
              <ul className="flex flex-col py-1" aria-label={t('log.tabs.diagnostics')}>
                {sorted.map((d, i) => (
                  <li key={i}>
                    <DiagnosticRow diagnostic={d} onJump={onJump} />
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
          <TabsContent value="raw" className="min-h-0 overflow-auto">
            {log ? (
              <pre className="px-3 py-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground/90" tabIndex={0} aria-label={t('log.tabs.raw')}>
                {log}
              </pre>
            ) : (
              <p className="px-3 py-3 text-sm text-muted-foreground">{t('log.noLog')}</p>
            )}
          </TabsContent>
        </Tabs>
      ) : null}
    </section>
  );
}

function DiagnosticRow({ diagnostic: d, onJump }: { diagnostic: Diagnostic; onJump(d: Diagnostic): void }) {
  const t = useT('compile');
  const message = useDiagnosticMessage();
  const location =
    d.file === null
      ? t('log.locationUnknown')
      : d.line === null
        ? t('log.locationNoLine', { file: d.file })
        : t('log.location', { file: d.file, line: d.line });
  const content = (
    <>
      <SeverityIcon severity={d.severity} className="mt-0.5 size-3.5 shrink-0" />
      <span className="sr-only">{t(`severity.${d.severity}`)}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-mono text-xs break-words">{message(d)}</span>
        <span className="block text-xs text-muted-foreground">{location}</span>
      </span>
    </>
  );
  if (d.file === null || d.line === null) {
    return <div className="flex items-start gap-2 px-3 py-1.5">{content}</div>;
  }
  return (
    <button
      type="button"
      className="flex w-full items-start gap-2 px-3 py-1.5 text-start outline-none hover:bg-muted/60 focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      title={t('log.goTo', { file: d.file, line: d.line })}
      onClick={() => onJump(d)}
    >
      {content}
    </button>
  );
}
