import type { WordCount } from '@core/application';
import { useT } from '@lib/i18n';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@lib/ui';
import { FileWarning } from 'lucide-react';
import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The word count of the project (session.wordCount(), read by the caller when
 * the dialog opens): the totals, the words of each file in reading order (the
 * list scrolls, so 200 files stay usable), the files named by \input or
 * \include that the project lacks, and one sentence on what is counted.
 * Numbers in the UI language's format. `count` null: the dialog is closed.
 */
export function WordCountDialog({ count, onOpenChange }: { count: WordCount | null; onOpenChange(open: boolean): void }) {
  const t = useT('editor');
  const { i18n } = useTranslation();
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const filesHeading = useId();
  const empty = count !== null && count.perFile.size === 0;
  return (
    <Dialog open={count !== null} onOpenChange={onOpenChange}>
      {count ? (
        <DialogContent data-slot="word-count" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('compileTools.wordCount.title')}</DialogTitle>
            <DialogDescription>{t('compileTools.wordCount.description')}</DialogDescription>
          </DialogHeader>
          {empty ? (
            <p className="text-sm text-muted-foreground">{t('compileTools.wordCount.noMainFile')}</p>
          ) : (
            <>
              <dl aria-label={t('compileTools.wordCount.totals')} className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
                {(
                  [
                    ['words', count.words],
                    ['headers', count.headers],
                    ['captions', count.captions],
                    ['inlineMath', count.inlineMath],
                    ['displayMath', count.displayMath],
                  ] as const
                ).map(([key, value]) => (
                  <div key={key} className="contents" data-count={key}>
                    <dt className={key === 'words' ? 'font-medium' : 'text-muted-foreground'}>{t(`compileTools.wordCount.${key}`)}</dt>
                    <dd className={key === 'words' ? 'text-end font-medium tabular-nums' : 'text-end tabular-nums'}>{number.format(value)}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex min-h-0 flex-col gap-1.5">
                <h3 id={filesHeading} className="text-sm font-medium">
                  {t('compileTools.wordCount.perFile')}
                </h3>
                {/* Focusable so a keyboard can scroll a long list. */}
                <div tabIndex={0} role="region" aria-labelledby={filesHeading} className="max-h-56 overflow-y-auto rounded-md border outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                  <table className="w-full table-fixed text-sm" data-slot="word-count-files">
                    <thead className="sticky top-0 bg-popover text-xs text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-2 py-1 text-start font-medium">
                          {t('compileTools.wordCount.file')}
                        </th>
                        <th scope="col" className="w-24 px-2 py-1 text-end font-medium">
                          {t('compileTools.wordCount.fileWords')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...count.perFile].map(([path, words]) => (
                        <tr key={path} className="border-t" data-path={path}>
                          <th scope="row" className="truncate px-2 py-1 text-start font-mono text-xs font-normal" title={path}>
                            {path}
                          </th>
                          <td className="px-2 py-1 text-end tabular-nums">{number.format(words)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
          {count.missing.length > 0 ? (
            <div data-slot="word-count-missing" className="flex flex-col gap-1 rounded-md border bg-secondary p-2 text-sm text-secondary-foreground">
              <h3 className="flex items-center gap-1.5 font-medium">
                <FileWarning className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                {t('compileTools.wordCount.missing', { count: count.missing.length })}
              </h3>
              <ul className="ps-6 font-mono text-xs">
                {count.missing.map((path) => (
                  <li key={path} className="list-disc break-all">
                    {path}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <DialogFooter showCloseButton closeLabel={t('common:actions.close')} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
