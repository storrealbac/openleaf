import { formatDuration, useT } from '@lib/i18n';
import { Badge, Button } from '@lib/ui';
import { CircleCheck, CircleDashed, CircleMinus, CircleSlash, CircleX, ClipboardCopy, LoaderCircle, Play } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { AppHeader } from '../settings/AppHeader';
import { initialRows, runChecks, type Check, type CheckRow, type CheckStatus } from './checks';

const ICONS: Record<CheckStatus, typeof CircleCheck> = {
  pending: CircleDashed,
  running: LoaderCircle,
  pass: CircleCheck,
  fail: CircleX,
  notConfigured: CircleMinus,
  skipped: CircleSlash,
};

/** `/selftest`: checks the visitor's browser and lets them copy the result into a bug report. */
export function SelftestScreen({ checks, initial }: { checks: readonly Check[]; initial?: CheckRow[] }) {
  const t = useT('selftest');
  const { i18n } = useTranslation();
  const [rows, setRows] = useState<CheckRow[]>(() => initial ?? initialRows(checks));
  const [running, setRunning] = useState(false);
  const summary = useRef<HTMLParagraphElement>(null);
  const finished = rows.every((r) => r.status !== 'pending' && r.status !== 'running');
  const ran = rows.some((r) => r.status === 'pass' || r.status === 'fail');
  const failed = rows.filter((r) => r.status === 'fail').length;

  const run = async () => {
    setRunning(true);
    try {
      await runChecks(checks, setRows);
    } finally {
      setRunning(false);
      requestAnimationFrame(() => summary.current?.focus());
    }
  };

  const copy = async () => {
    const lines = [
      `${t('title')} — ${new Date().toISOString()}`,
      navigator.userAgent,
      ...rows.map((r) => `${t(`checks.${r.id}`)}: ${t(`result.${r.status}`)}${r.ms !== null ? ` (${Math.round(r.ms)} ms)` : ''}${r.details ? ` — ${r.details}` : ''}`),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast.success(t('copied'));
    } catch {
      toast.error(t('common:errors.unexpected'));
    }
  };

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main id="main" className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-8">
        <div className="flex flex-col gap-2">
          <h1 className="text-xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('intro')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => void run()} disabled={running}>
            {running ? <LoaderCircle className="animate-spin" aria-hidden /> : <Play aria-hidden />}
            {running ? t('running') : ran ? t('rerun') : t('run')}
          </Button>
          <Button variant="outline" onClick={() => void copy()} disabled={!ran || running}>
            <ClipboardCopy aria-hidden />
            {t('copy')}
          </Button>
          {ran && finished ? (
            <p ref={summary} tabIndex={-1} role="status" className="ms-2 text-sm font-medium outline-none" data-failed={failed}>
              {failed === 0 ? t('summary.allPassed') : t('summary.failed', { count: failed })}
            </p>
          ) : null}
        </div>
        <div className="overflow-hidden rounded-xl border">
          <table className="w-full text-sm" aria-label={t('table.label')}>
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('table.check')}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-medium">
                  {t('table.result')}
                </th>
                <th scope="col" className="px-3 py-2 text-end font-medium">
                  {t('table.time')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const Icon = ICONS[r.status];
                const hint =
                  r.status === 'notConfigured'
                    ? r.id === 'relay' || r.id === 'google'
                      ? t(`notConfigured.${r.id}`)
                      : t('notConfiguredHint')
                    : r.status === 'skipped'
                      ? t('skippedHint')
                      : null;
                return (
                  <tr key={r.id} className="border-t align-top" data-check={r.id} data-status={r.status}>
                    <th scope="row" className="px-3 py-2.5 text-start font-medium">
                      {t(`checks.${r.id}`)}
                      {r.details ? <span className="mt-0.5 block font-mono text-xs font-normal break-all text-muted-foreground">{r.details}</span> : null}
                      {hint ? <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{hint}</span> : null}
                    </th>
                    <td className="px-3 py-2.5">
                      <Badge variant={r.status === 'fail' ? 'destructive' : r.status === 'pass' ? 'default' : 'secondary'} className="gap-1">
                        <Icon className={r.status === 'running' ? 'size-3 animate-spin' : 'size-3'} aria-hidden />
                        {t(`result.${r.status}`)}
                      </Badge>
                    </td>
                    <td className="px-3 py-2.5 text-end text-muted-foreground tabular-nums">{r.ms !== null ? formatDuration(r.ms, i18n.language) : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">{t('copyHint')}</p>
      </main>
    </div>
  );
}
