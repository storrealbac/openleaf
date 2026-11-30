// The PDF viewer (PDF.js) loads when there is a PDF to show, or while a compile runs that will
// make one (`preload`). Until then the pane shows a stand-in drawn exactly like the viewer with
// no document (libs/pdf-viewer/src/PdfViewer.tsx: toolbar with its controls disabled, the
// "no PDF" text), so nothing moves or changes when the viewer takes its place. Keep the two in
// step: the PdfPane and Workspace stories' screenshots of a pane without a PDF compare them.
import { useT } from '@lib/i18n';
import type { PdfViewerProps } from '@lib/pdf-viewer';
import { Button, cn } from '@lib/ui';
import { LocateFixed, MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, type CSSProperties } from 'react';
import { FeatureFailed, feature, useFeature } from './feature';

// pdf-viewer.client.ts: React Router leaves it out of the server build, where PDF.js must not be evaluated.
export const pdfViewerPart = feature('pdf-viewer', () => import('../features/workspace/pdf-viewer.client'));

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

export function PdfViewer({ preload = false, ...props }: PdfViewerProps & { preload?: boolean }) {
  const { module, status, retry } = useFeature(pdfViewerPart, props.pdf !== null);
  useEffect(() => {
    if (preload) pdfViewerPart.preload();
  }, [preload]);
  if (module !== null) return <module.PdfViewer {...props} />;
  return <StandIn {...props} status={props.pdf === null ? 'empty' : status === 'failed' ? 'failed' : 'loading'} onRetry={retry} />;
}

function StandIn({ theme, labels, onLocate, status, onRetry }: PdfViewerProps & { status: 'empty' | 'loading' | 'failed'; onRetry(): void }) {
  const t = useT();
  const canLocate = onLocate !== undefined;
  return (
    <div
      data-slot="pdf-viewer"
      data-stand-in=""
      data-theme={theme}
      className={cn('flex h-full w-full flex-col overflow-hidden bg-muted text-foreground', theme === 'dark' && 'dark')}
      style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%', overflow: 'hidden', colorScheme: theme }}
    >
      <div role="toolbar" aria-label={labels.toolbar} className="flex h-10 shrink-0 items-center gap-1 border-b border-border bg-background px-2">
        <span className="min-w-0 flex-1 truncate px-1 text-sm text-muted-foreground tabular-nums" />
        <Button variant="ghost" size="icon-sm" aria-label={labels.zoomOut} title={labels.zoomOut} disabled>
          <ZoomOut aria-hidden />
        </Button>
        <span className="w-12 text-center text-xs text-muted-foreground tabular-nums" />
        <Button variant="ghost" size="icon-sm" aria-label={labels.zoomIn} title={labels.zoomIn} disabled>
          <ZoomIn aria-hidden />
        </Button>
        {canLocate && labels.locate !== undefined ? (
          <Button variant="ghost" size="icon-sm" aria-label={labels.locate} title={labels.locate} disabled>
            <LocateFixed aria-hidden />
          </Button>
        ) : null}
        <Button variant="ghost" size="icon-sm" aria-label={labels.fitWidth} title={labels.fitWidth} aria-pressed={false} disabled>
          <MoveHorizontal aria-hidden />
        </Button>
      </div>
      <div
        data-slot="pdf-scroll"
        role="region"
        aria-label={labels.pages}
        aria-keyshortcuts={canLocate ? 'Shift+F10 ContextMenu' : undefined}
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        style={{ position: 'relative', flex: '1 1 0', minHeight: 0, overflow: 'auto', overflowAnchor: 'none', scrollbarGutter: 'stable' }}
      >
        <div />
        {status === 'empty' ? (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-foreground/75" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {labels.empty}
          </div>
        ) : null}
        {status === 'failed' ? (
          <div className="absolute inset-0 flex">
            <FeatureFailed kind="fill" name={pdfViewerPart.name} onRetry={onRetry} />
          </div>
        ) : null}
      </div>
      {/* While the viewer's code arrives the pages area stays blank, as the viewer leaves it while a PDF loads. */}
      <div role="status" aria-live="polite" data-slot="pdf-announce" data-lazy={pdfViewerPart.name} data-lazy-state={status} style={visuallyHidden}>
        {status === 'loading' ? t('status.loading') : ''}
      </div>
    </div>
  );
}
