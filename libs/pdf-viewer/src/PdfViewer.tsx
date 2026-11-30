import type { PdfBox } from '@core/domain';
import { Button, cn } from '@lib/ui';
import { LocateFixed, MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react';
import { HIGHLIGHT, ViewerController, type ViewerState } from './viewer';

/** Every text the viewer shows. The app passes translated values. */
export interface PdfViewerLabels {
  /** Accessible name of the toolbar. */
  toolbar: string;
  zoomIn: string;
  zoomOut: string;
  fitWidth: string;
  /** Shown when there is no PDF. */
  empty: string;
  pageStatus(page: number, total: number): string;
  /**
   * Accessible name of the scrolling area that holds the pages (it takes the
   * focus, and the locate keys work there). Optional until the app supplies it;
   * without it the area has no name.
   */
  pages?: string;
  /**
   * Name of the toolbar button that asks where the center of the view comes
   * from. Optional until the app supplies it; without it there is no button
   * (the keys still work).
   */
  locate?: string;
  /**
   * Announced politely when a highlight is shown. Optional until the app
   * supplies it; without it nothing is announced.
   */
  highlighted?(page: number): string;
}

/** A located box to show: scrolled into view and marked briefly. A new token shows it again. */
export interface PdfHighlight {
  box: PdfBox;
  token: number;
}

export interface PdfViewerProps {
  pdf: Uint8Array | null;
  theme: 'light' | 'dark';
  labels: PdfViewerLabels;
  onPointClick?(p: { page: number; x: number; y: number }): void;   // PDF points, origin bottom-left
  highlight?: { box: PdfBox; token: number } | null;    // scrolls the box into view and marks it briefly; a new token repeats it for the same box
  onLocate?(p: { page: number; x: number; y: number }): void;   // the user asked where this place comes from (double click, or the context key on a focused page)
  /**
   * For tests and stories only: how long a highlight stays, in milliseconds,
   * instead of about two seconds. `Infinity` holds it, for stable screenshots.
   */
  testHighlightDurationMs?: number;
}

const visuallyHidden: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
};

const INITIAL: ViewerState = { hasDocument: false, loading: false, page: 0, total: 0, zoom: 1, fitWidth: true };

/**
 * PDF preview on PDF.js: pages in one continuous scroll, rendered lazily near the
 * viewport at the device pixel ratio. A new `pdf` replaces the old one without a
 * blank frame, at the same page and offset; `pdf` may change once a second.
 */
export function PdfViewer({ pdf, theme, labels, onPointClick, highlight = null, onLocate, testHighlightDurationMs }: PdfViewerProps): JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<ViewerController | null>(null);
  const onPointClickRef = useRef(onPointClick);
  const onLocateRef = useRef(onLocate);
  const [state, setState] = useState<ViewerState>(INITIAL);
  // The page of the highlight on screen, and a count that makes a repeat announce again.
  const [shown, setShown] = useState<{ page: number; count: number } | null>(null);
  const countRef = useRef(0);
  const canLocate = onLocate !== undefined;

  useEffect(() => {
    onPointClickRef.current = onPointClick;
    onLocateRef.current = onLocate;
  });

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const host = hostRef.current;
    if (!scroller || !host) return;
    const controller = new ViewerController({
      scroller,
      host,
      onState: setState,
      onClick: (p) => onPointClickRef.current?.(p),
      onLocate: (p) => onLocateRef.current?.(p),
      canLocate: () => onLocateRef.current !== undefined,
      onHighlight: (page) => {
        if (page === null) {
          setShown(null);
          return;
        }
        countRef.current += 1;
        setShown({ page, count: countRef.current });
      },
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
      setState(INITIAL);
    };
  }, []);

  // Before the highlight: a highlight given with a new PDF belongs to that PDF.
  useEffect(() => {
    controllerRef.current?.setPdf(pdf);
  }, [pdf]);

  useEffect(() => {
    controllerRef.current?.setHighlight(highlight, testHighlightDurationMs ?? HIGHLIGHT.durationMs);
  }, [highlight, testHighlightDurationMs]);

  const percent = useMemo(
    () => new Intl.NumberFormat(typeof document === 'undefined' ? undefined : document.documentElement.lang || undefined, { style: 'percent', maximumFractionDigits: 0 }),
    [],
  );
  const showEmpty = !state.hasDocument && !state.loading;

  return (
    <div
      data-slot="pdf-viewer"
      data-theme={theme}
      className={cn('flex h-full w-full flex-col overflow-hidden bg-muted text-foreground', theme === 'dark' && 'dark')}
      style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%', overflow: 'hidden', colorScheme: theme }}
    >
      <div role="toolbar" aria-label={labels.toolbar} className="flex h-10 shrink-0 items-center gap-1 border-b border-border bg-background px-2">
        <span className="min-w-0 flex-1 truncate px-1 text-sm text-muted-foreground tabular-nums">
          {state.hasDocument ? labels.pageStatus(state.page, state.total) : null}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label={labels.zoomOut} title={labels.zoomOut} disabled={!state.hasDocument} onClick={() => controllerRef.current?.zoomOut()}>
          <ZoomOut aria-hidden />
        </Button>
        <span className="w-12 text-center text-xs text-muted-foreground tabular-nums">{state.hasDocument ? percent.format(state.zoom) : null}</span>
        <Button variant="ghost" size="icon-sm" aria-label={labels.zoomIn} title={labels.zoomIn} disabled={!state.hasDocument} onClick={() => controllerRef.current?.zoomIn()}>
          <ZoomIn aria-hidden />
        </Button>
        {canLocate && labels.locate !== undefined ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={labels.locate}
            title={labels.locate}
            disabled={!state.hasDocument}
            onClick={() => controllerRef.current?.locateCenter()}
          >
            <LocateFixed aria-hidden />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={labels.fitWidth}
          title={labels.fitWidth}
          aria-pressed={state.hasDocument && state.fitWidth}
          disabled={!state.hasDocument}
          onClick={() => controllerRef.current?.fitWidth()}
        >
          <MoveHorizontal aria-hidden />
        </Button>
      </div>
      <div
        ref={scrollerRef}
        data-slot="pdf-scroll"
        role="region"
        aria-label={labels.pages}
        aria-keyshortcuts={canLocate ? 'Shift+F10 ContextMenu' : undefined}
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        style={{ position: 'relative', flex: '1 1 0', minHeight: 0, overflow: 'auto', overflowAnchor: 'none', scrollbarGutter: 'stable' }}
      >
        <div ref={hostRef} />
        {showEmpty ? (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-foreground/75" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {labels.empty}
          </div>
        ) : null}
      </div>
      <div role="status" aria-live="polite" data-slot="pdf-announce" style={visuallyHidden}>
        {shown && labels.highlighted ? `${labels.highlighted(shown.page)}${shown.count % 2 === 0 ? '\u00a0' : ''}` : ''}
      </div>
    </div>
  );
}
