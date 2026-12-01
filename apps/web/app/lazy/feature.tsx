// A part of the app whose code is fetched the first time it is needed, and what is shown
// meanwhile. Not React.lazy: a rejected lazy() keeps its rejection for good, so a part whose
// download failed (offline for a moment) could never be tried again without a reload
// (https://react.dev/reference/react/lazy). A part that a deploy removed can never be, and then
// "Try again" reloads the page. Not Suspense either: a boundary that suspends
// would hide what is already on screen, and the app layout's own boundary would blank the page.
// See apps/web/CODE-SPLITTING.md for every part loaded this way.
import { useT } from '@lib/i18n';
import { Button, cn } from '@lib/ui';
import { CircleAlert, LoaderCircle, RotateCw } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { reloadIfSiteAnswers } from './reload';

export type FeatureStatus = 'idle' | 'loading' | 'ready' | 'failed';

export interface FeatureSnapshot<M> {
  status: FeatureStatus;
  module: M | null;
}

/** One part's code: fetched once, shared by every place that shows it. */
export interface Feature<M> {
  /** For the data-lazy attribute of the wait and failure states (tests, debugging). */
  readonly name: string;
  /** Fetches the code (once; again after a failure). */
  load(): Promise<M>;
  /** Starts fetching, for a pointer over or a focus on the control that opens the part. Failures are quiet. */
  preload(): void;
  /** Fetches again because the person asked to; when that fails too, the page reloads if the site answers. */
  retry(): void;
  getSnapshot(): FeatureSnapshot<M>;
  subscribe(listener: () => void): () => void;
}

/** `importer` is a literal `() => import('...')`, so the bundler makes the part a chunk of its own. */
export function feature<M>(name: string, importer: () => Promise<M>): Feature<M> {
  let snapshot: FeatureSnapshot<M> = { status: 'idle', module: null };
  let pending: Promise<M> | null = null;
  const listeners = new Set<() => void>();
  const set = (next: FeatureSnapshot<M>) => {
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  const load = (): Promise<M> => {
    if (snapshot.module !== null) return Promise.resolve(snapshot.module);
    if (pending) return pending;
    const started = importer().then(
      (module) => {
        pending = null;
        set({ status: 'ready', module });
        return module;
      },
      (error: unknown) => {
        pending = null;
        set({ status: 'failed', module: null });
        throw error;
      },
    );
    pending = started;
    set({ status: 'loading', module: null });
    return started;
  };
  return {
    name,
    load,
    preload() {
      load().catch(() => {});
    },
    retry() {
      load().catch(reloadIfSiteAnswers);
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The part's state for a place that shows it. `wanted`: the place shows the part now (a dialog
 * is open, a pane is shown); the code is fetched then, and again when it is wanted anew after a
 * failure.
 */
export function useFeature<M>(part: Feature<M>, wanted: boolean): FeatureSnapshot<M> & { retry(): void } {
  const snapshot = useSyncExternalStore(part.subscribe, part.getSnapshot, part.getSnapshot);
  useEffect(() => {
    if (!wanted) return;
    const status = part.getSnapshot().status;
    if (status === 'idle' || status === 'failed') part.load().catch(() => {});
  }, [part, wanted]);
  const status: FeatureStatus = snapshot.status === 'idle' && wanted ? 'loading' : snapshot.status;
  return { status, module: snapshot.module, retry: part.retry };
}

/**
 * How a place waits:
 * - `overlay`: a dialog. Nothing in the page moves; a small note in the middle of the window
 *   after a moment, announced at once. The focus stays on the control that opened it, and the
 *   dialog takes it (and later gives it back) as it always does.
 * - `fill`: a pane (history, review, chat). The pane is already in its place; the note is in its middle.
 * - `quiet`: announced only; nothing is drawn (the symbol palette, which opens below the editor).
 * - a class name: a box of the part's own size and look, so that nothing moves when it arrives
 *   (the formatting toolbar), with the announcement inside.
 */
export type WaitKind = 'overlay' | 'fill' | 'quiet' | { reserve: string };

/** A short wait draws nothing: the note appears only after this long. */
const VISIBLE_AFTER_MS = 400;

function useShownAfter(ms: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(id);
  }, [ms]);
  return shown;
}

export function FeatureWait({ kind, name }: { kind: WaitKind; name: string }) {
  const t = useT();
  const shown = useShownAfter(VISIBLE_AFTER_MS);
  const label = t('status.loading');
  if (kind === 'quiet' || typeof kind === 'object') {
    return (
      <div role="status" data-lazy={name} data-lazy-state="loading" className={typeof kind === 'object' ? kind.reserve : 'sr-only'}>
        <span className="sr-only">{label}</span>
      </div>
    );
  }
  const note = (
    <span
      className={cn(
        'flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm text-muted-foreground shadow-sm',
        !shown && 'invisible',
      )}
    >
      <LoaderCircle className="size-4 animate-spin" aria-hidden />
      {label}
    </span>
  );
  return (
    <div
      role="status"
      data-lazy={name}
      data-lazy-state="loading"
      className={
        kind === 'overlay'
          ? 'pointer-events-none fixed inset-0 z-50 flex items-center justify-center'
          : 'flex h-full min-h-0 min-w-0 flex-1 items-center justify-center bg-background p-4'
      }
    >
      {note}
    </div>
  );
}

/** The part's code did not arrive: said, with a way to try again (and to close, where the part can be closed). */
export function FeatureFailed({ kind, name, onRetry, onClose }: { kind: WaitKind; name: string; onRetry(): void; onClose?: (() => void) | undefined }) {
  const t = useT();
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
        <span className="min-w-0">{t('errors.unexpected')}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {/* The control the user just used asked for this part: the focus goes to the way out of the failure. */}
        <Button size={kind === 'overlay' || kind === 'fill' ? 'sm' : 'xs'} variant="outline" onClick={onRetry} autoFocus={kind === 'overlay'}>
          <RotateCw aria-hidden />
          {t('actions.retry')}
        </Button>
        {onClose ? (
          <Button size={kind === 'overlay' || kind === 'fill' ? 'sm' : 'xs'} variant="ghost" onClick={onClose}>
            {t('actions.close')}
          </Button>
        ) : null}
      </span>
    </>
  );
  if (kind === 'overlay') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4" data-lazy={name} data-lazy-state="failed">
        <div role="alert" className="flex max-w-md flex-col gap-3 rounded-xl border bg-background p-4 text-sm shadow-lg">
          {body}
        </div>
      </div>
    );
  }
  if (kind === 'fill') {
    return (
      <div role="alert" data-lazy={name} data-lazy-state="failed" className="flex h-full min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-background p-4 text-center text-sm">
        {body}
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-lazy={name}
      data-lazy-state="failed"
      className={cn('flex items-center justify-between gap-2 px-2 text-xs', typeof kind === 'object' ? kind.reserve : 'shrink-0 border-t bg-background py-1.5')}
    >
      {body}
    </div>
  );
}

/**
 * Shows `children(module)` once the part's code is here, from then on exactly as the place
 * showed the part before it was split (a dialog stays mounted while closed, as it was). Before:
 * nothing while the part is not wanted, else the wait or the failure.
 */
export function Lazy<M>({
  part,
  wanted,
  wait,
  onClose,
  children,
}: {
  part: Feature<M>;
  wanted: boolean;
  wait: WaitKind;
  /** Closes the place (a dialog's onOpenChange(false), a pane's onClose) from the failure state. */
  onClose?: (() => void) | undefined;
  children(module: M): ReactNode;
}) {
  const { status, module, retry } = useFeature(part, wanted);
  if (module !== null) return children(module);
  if (!wanted) return null;
  if (status === 'failed') return <FeatureFailed kind={wait} name={part.name} onRetry={retry} onClose={onClose} />;
  return <FeatureWait kind={wait} name={part.name} />;
}
