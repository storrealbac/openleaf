import { useT } from '@lib/i18n';
import { Info } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

export type LocateNoticeKind = 'not-ready' | 'nothing-in-pdf' | 'nothing-in-source';

export interface LocateNoticeState {
  where: 'editor' | 'pdf';
  kind: LocateNoticeKind;
  token: number;
}

const NOTICE_MS = 4000;

export function useLocateNotice(): { notice: LocateNoticeState | null; show(where: LocateNoticeState['where'], kind: LocateNoticeKind): void; clear(): void } {
  const [notice, setNotice] = useState<LocateNoticeState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const token = useRef(0);
  const clear = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setNotice(null);
  }, []);
  const show = useCallback(
    (where: LocateNoticeState['where'], kind: LocateNoticeKind) => {
      if (timer.current !== null) clearTimeout(timer.current);
      token.current += 1;
      setNotice({ where, kind, token: token.current });
      timer.current = setTimeout(() => setNotice(null), NOTICE_MS);
    },
    [],
  );
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);
  return { notice, show, clear };
}

const TEXT = {
  'not-ready': 'compileTools.notice.notReady',
  'nothing-in-pdf': 'compileTools.notice.nothingInPdf',
  'nothing-in-source': 'compileTools.notice.nothingInSource',
} as const;

export function LocateNotice({ notice }: { notice: LocateNoticeState | null }) {
  const t = useT('editor');
  return (
    <div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
      {notice ? (
        <p
          key={notice.token}
          data-slot="locate-notice"
          data-kind={notice.kind}
          className="flex max-w-md items-center gap-1.5 rounded-md border bg-popover px-2.5 py-1.5 text-sm text-popover-foreground shadow-sm [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
        >
          <Info aria-hidden />
          {t(TEXT[notice.kind])}
        </p>
      ) : null}
    </div>
  );
}
