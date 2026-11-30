import { useCodemirrorPhrases, useT } from '@lib/i18n';
import { Badge, Button } from '@lib/ui';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react';
import { DiffController, type DiffStatus } from './diff-view/controller';
import { ADDED_PHRASE, REMOVED_PHRASE } from './diff-view/marks';
import { prepareTexts } from './diff-view/texts';

export interface DiffViewProps { before: string; after: string; beforeLabel: string; afterLabel: string; mode: 'unified' | 'side-by-side'; language?: 'latex' | 'bibtex' | 'plain' }

// Layout that must hold even where the page's stylesheet was not built from this file.
const ROOT_STYLE: CSSProperties = { display: 'flex', flexDirection: 'column', flex: '1 1 0', minHeight: 0, minWidth: 0, height: '100%' };
const HOST_STYLE: CSSProperties = { flex: '1 1 0', minHeight: 0, minWidth: 0, overflow: 'hidden', position: 'relative' };
const COLUMNS_STYLE: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr' };

/**
 * A read-only view of what changed from `before` to `after`, on @codemirror/merge.
 *
 * - `unified`: one column, the removed lines above the added ones; `side-by-side`: two
 *   aligned columns, `before` on the left. The labels head the columns, or form a legend.
 * - Every changed line carries a `+` or `−` in a gutter and, for screen readers, the
 *   words "Added line" or "Removed line". Next and previous change are buttons and
 *   Alt+ArrowDown / Alt+ArrowUp in the text; each move is announced ("Change 2 of 3",
 *   with its lines added and removed).
 * - Unchanged stretches are collapsed: a click on one expands it, and a toggle shows all.
 * - Line endings are normalised before comparing (a note says when they differ), and
 *   identical texts show a "no changes" message instead of an empty view.
 * - Light or dark follows the kit's `dark` class on an ancestor (the app sets it on <html>).
 *
 * The CodeMirror views are created on mount and destroyed on unmount. A change of
 * labels or language updates them in place; new texts get a new state in the same
 * unified view, or a new side-by-side view (the old one destroyed); a change of mode
 * swaps the view and scrolls the new one to the line that was at the top.
 * The texts are shown as text only, never parsed as markup.
 */
export function DiffView(props: DiffViewProps): JSX.Element {
  const { before, after, beforeLabel, afterLabel, mode, language = 'latex' } = props;
  const t = useT('editor');
  const cmPhrases = useCodemirrorPhrases();
  const texts = useMemo(() => prepareTexts(before, after), [before, after]);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<DiffStatus | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const controller = useRef<DiffController | null>(null);

  const phrases = useMemo(
    () => ({
      ...cmPhrases,
      '$ unchanged lines': t('diff.unchangedLines'),
      [ADDED_PHRASE]: t('diff.addedLine'),
      [REMOVED_PHRASE]: t('diff.removedLine'),
    }),
    [cmPhrases, t],
  );
  const labels = useMemo(
    () => ({
      before: beforeLabel,
      after: afterLabel,
      unified: t('diff.unifiedLabel', { before: beforeLabel, after: afterLabel }),
      sideBySide: t('diff.sideBySideLabel', { before: beforeLabel, after: afterLabel }),
    }),
    [beforeLabel, afterLabel, t],
  );

  // Declared before the effect that feeds it, so the controller exists when that runs.
  useLayoutEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const created = new DiffController(parent, setStatus);
    controller.current = created;
    return () => {
      controller.current = null;
      created.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const c = controller.current;
    if (!c) return;
    // Identical texts: no view. The status is not shown then, and the next update reports a new one.
    if (texts.identical) c.clear();
    else c.update({ before: texts.before, after: texts.after, mode, language, expanded, labels, phrases });
  }, [texts, mode, language, expanded, labels, phrases]);

  const kind = texts.identical ? null : texts.before === '' ? 'new' : texts.after === '' ? 'removed' : null;
  const index = status?.index ?? -1;
  const total = status?.changes ?? 0;

  return (
    <section data-slot="diff-view" style={ROOT_STYLE} className="bg-background text-foreground">
      {texts.identical ? (
        <p data-slot="diff-no-changes" className="text-muted-foreground m-auto p-6 text-center text-sm">
          {texts.lineEndingsDiffer
            ? t('diff.lineEndingsOnly')
            : t('diff.noChanges', { before: beforeLabel, after: afterLabel })}
        </p>
      ) : (
        <>
          <div role="group" aria-label={t('diff.toolbar')} className="flex flex-wrap items-center gap-2 border-b px-2 py-1.5 text-sm">
            {kind === 'new' && <Badge variant="secondary">{t('diff.newFile')}</Badge>}
            {kind === 'removed' && <Badge variant="secondary">{t('diff.removedFile')}</Badge>}
            {status && (
              <ul className="text-muted-foreground flex flex-wrap gap-x-3" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                <li>{t('diff.changes', { count: status.changes })}</li>
                {status.added > 0 && <li>{t('diff.linesAdded', { count: status.added })}</li>}
                {status.removed > 0 && <li>{t('diff.linesRemoved', { count: status.removed })}</li>}
              </ul>
            )}
            <div className="ms-auto flex flex-wrap gap-1">
              <Button
                variant="outline"
                size="sm"
                aria-keyshortcuts="Alt+ArrowUp"
                disabled={index <= 0}
                focusableWhenDisabled
                onClick={() => controller.current?.previous()}
              >
                {t('diff.previous')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                aria-keyshortcuts="Alt+ArrowDown"
                disabled={total === 0 || index >= total - 1}
                focusableWhenDisabled
                onClick={() => controller.current?.next()}
              >
                {t('diff.next')}
              </Button>
              <Button variant="ghost" size="sm" aria-pressed={expanded} onClick={() => setExpanded((e) => !e)}>
                {t('diff.showUnchanged')}
              </Button>
            </div>
          </div>
          {texts.lineEndingsDiffer && (
            <p className="text-muted-foreground border-b px-3 py-1 text-xs">{t('diff.lineEndingsIgnored')}</p>
          )}
          {mode === 'side-by-side' ? (
            <div style={COLUMNS_STYLE} className="border-b text-sm font-medium">
              <div className="truncate px-3 py-1">{beforeLabel}</div>
              <div className="truncate border-s px-3 py-1">{afterLabel}</div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-x-4 border-b px-3 py-1 text-sm">
              <div>
                <span aria-hidden="true" className="me-1 font-bold">−</span>
                <span>{beforeLabel}</span>
              </div>
              <div>
                <span aria-hidden="true" className="me-1 font-bold">+</span>
                <span>{afterLabel}</span>
              </div>
            </div>
          )}
          <div role="status" className="sr-only">
            {status && status.index >= 0 && (
              <>
                <span>{t('diff.position', { current: status.index + 1, total: status.changes })}</span>
                {status.current && status.current.removed > 0 && (
                  <span> {t('diff.linesRemoved', { count: status.current.removed })}</span>
                )}
                {status.current && status.current.added > 0 && (
                  <span> {t('diff.linesAdded', { count: status.current.added })}</span>
                )}
              </>
            )}
          </div>
        </>
      )}
      <div ref={host} data-slot="diff-view-host" hidden={texts.identical} style={HOST_STYLE} />
    </section>
  );
}
