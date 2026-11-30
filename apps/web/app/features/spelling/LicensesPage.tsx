import { useT } from '@lib/i18n';
import { ChevronRight, CircleAlert } from 'lucide-react';
import type { LicenseEntry, LicenseGroup } from './licenses';

const GROUPS: readonly LicenseGroup[] = ['spelling', 'builtIn', 'editor'];

/**
 * The "Licenses" page (M4f): every notice the third-party code and data the app ships asks
 * to be shown. Each entry gives its name, version, licence, copyright line and where its
 * source is; its full notice texts are behind a "Show the full text" disclosure (a native
 * one, so it works in the prerendered page before any script runs). A notice that is still
 * missing says so. Every text is someone else's: it is shown as plain text, never as markup.
 */
export function LicensesPage({ entries, missing }: { entries: readonly LicenseEntry[]; missing: readonly string[] }) {
  const t = useT('privacy');
  return (
    <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 py-12" data-slot="licenses">
      <h1 className="text-2xl font-semibold tracking-tight">{t('licenses.title')}</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t('licenses.intro')}</p>
      {missing.length > 0 ? (
        <p data-slot="licenses-missing" className="mt-6 flex gap-2 rounded-lg border border-dashed p-3 text-sm">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          {t('licenses.missingSummary', { names: missing.join(', ') })}
        </p>
      ) : null}
      {GROUPS.map((group) => {
        const list = entries.filter((e) => e.group === group);
        if (list.length === 0) return null;
        return (
          <section key={group} aria-labelledby={`licenses-${group}`} className="mt-10">
            <h2 id={`licenses-${group}`} className="text-lg font-semibold">
              {t(`licenses.groups.${group}`)}
            </h2>
            <ul className="mt-4 flex flex-col gap-4">
              {list.map((entry) => (
                <li key={entry.id}>
                  <Entry entry={entry} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </main>
  );
}

function Entry({ entry }: { entry: LicenseEntry }) {
  const t = useT('privacy');
  const what = entry.textKey ? t(`licenses.${entry.textKey}.what`) : entry.what;
  const note = entry.textKey ? t(`licenses.${entry.textKey}.note`) : entry.note;
  const titleId = `license-${entry.id}`;
  return (
    <article aria-labelledby={titleId} data-slot="license-entry" data-package={entry.name} data-missing={entry.notices === null} className="rounded-xl border p-4">
      <h3 id={titleId} className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">
        {entry.name}
      </h3>
      {what ? <p className="mt-1 text-sm text-muted-foreground">{what}</p> : null}
      <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">{t('licenses.fields.version')}</dt>
        <dd className="min-w-0 [overflow-wrap:anywhere]">{entry.version}</dd>
        <dt className="text-muted-foreground">{t('licenses.fields.license')}</dt>
        <dd className="min-w-0 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{entry.license}</dd>
        {entry.declared ? (
          <>
            <dt className="text-muted-foreground">{t('licenses.fields.declared')}</dt>
            <dd className="min-w-0 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{entry.declared}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">{t('licenses.fields.copyright')}</dt>
        <dd className="min-w-0 [overflow-wrap:anywhere]">{entry.copyright}</dd>
        <dt className="text-muted-foreground">{t('licenses.fields.source')}</dt>
        <dd className="flex min-w-0 flex-col gap-0.5">
          {entry.source.map((url) => (
            <a key={url} href={url} rel="noopener noreferrer" className="w-fit text-xs underline underline-offset-2 [overflow-wrap:anywhere] hover:text-foreground">
              {url}
            </a>
          ))}
        </dd>
        {note ? (
          <>
            <dt className="text-muted-foreground">{t('licenses.fields.note')}</dt>
            <dd className="min-w-0 text-muted-foreground">{note}</dd>
          </>
        ) : null}
      </dl>
      {entry.notices === null ? (
        <p data-slot="license-missing" className="mt-3 flex items-center gap-1.5 text-sm font-medium">
          <CircleAlert className="size-4 shrink-0" aria-hidden />
          {t('licenses.missing')}
        </p>
      ) : (
        <details className="group mt-3" data-slot="license-text">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-md text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none rtl:-scale-x-100" aria-hidden />
            {t('licenses.showText')}
            <span className="sr-only"> {t('licenses.showTextOf', { name: entry.name })}</span>
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            {entry.notices.map((notice) => (
              <figure key={notice.file} className="flex flex-col gap-1.5">
                <figcaption className="font-mono text-xs text-muted-foreground">{notice.file}</figcaption>
                <pre className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" tabIndex={0}>
                  {notice.text}
                </pre>
              </figure>
            ))}
          </div>
        </details>
      )}
    </article>
  );
}
