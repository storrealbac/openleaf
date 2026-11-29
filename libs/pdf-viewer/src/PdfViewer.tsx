import { Button, cn } from '@lib/ui';
import { MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react';
import { ViewerController, type ViewerState } from './viewer';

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
}

export interface PdfViewerProps {
  pdf: Uint8Array | null;
  theme: 'light' | 'dark';
  labels: PdfViewerLabels;
  onPointClick?(p: { page: number; x: number; y: number }): void;   // PDF points, origin bottom-left
}

const INITIAL: ViewerState = { hasDocument: false, loading: false, page: 0, total: 0, zoom: 1, fitWidth: true };

/**
 * PDF preview on PDF.js: pages in one continuous scroll, rendered lazily near the
 * viewport at the device pixel ratio. A new `pdf` replaces the old one without a
 * blank frame, at the same page and offset; `pdf` may change once a second.
 */
export function PdfViewer({ pdf, theme, labels, onPointClick }: PdfViewerProps): JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<ViewerController | null>(null);
  const onPointClickRef = useRef(onPointClick);
  const [state, setState] = useState<ViewerState>(INITIAL);

  useEffect(() => {
    onPointClickRef.current = onPointClick;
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
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
      setState(INITIAL);
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.setPdf(pdf);
  }, [pdf]);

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
    </div>
  );
}
