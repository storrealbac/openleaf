import { useT } from '@lib/i18n';
import { ChevronRight, CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { LicenseEntry, LicenseGroup, SharedText } from './licenses';

// Types only from licenses.ts: its values read every notice text, which must stay out of the
// page's JavaScript (they arrive in the loader's data). Same order as LICENSE_GROUPS there.
const GROUPS: readonly LicenseGroup[] = ['app', 'editor', 'pdf', 'tex', 'spelling', 'builtIn', 'other'];

/**
 * The "Licenses" page: every notice the code and data the site ships or serves ask to be
 * shown, and the offer of this app's own source (AGPL-3.0, section 13). Each entry gives its
 * name, version, licence, copyright line and where its source is; its notice texts are behind a
 * "Show the full text" disclosure (a native one, so it works in the prerendered page before any
 * script runs). A text that several entries share is shown once, in the last section, and each
 * entry links to it. A notice that is still missing says so, and the list of them comes first.
 * Every text is someone else's: it is shown as plain text, never as markup.
 *
 * `sourceUrl` is the public source repository (features/spelling/source-repository.ts); null
 * says that the source will be linked here.
 */
export function LicensesPage({
  entries,
  texts = [],
  missing,
  sourceUrl,
}: {
  entries: readonly LicenseEntry[];
  texts?: readonly SharedText[];
  missing: readonly string[];
  sourceUrl: string | null;
}) {
  const t = useT('privacy');
  const byId = new Map(texts.map((s) => [s.id, s]));
  return (
    <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 py-12" data-slot="licenses">
      <h1 className="text-2xl font-semibold tracking-tight">{t('licenses.title')}</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t('licenses.intro')}</p>
      <p id="source" data-slot="source-offer" data-source-set={sourceUrl !== null} className="mt-4 rounded-lg border p-3 text-sm leading-relaxed">
        {sourceUrl ? (
          <>
            {t('licenses.source.offer')}{' '}
            <a href={sourceUrl} rel="noopener noreferrer" className="font-medium underline underline-offset-2 [overflow-wrap:anywhere] hover:text-foreground">
              {sourceUrl}
            </a>
          </>
        ) : (
          t('licenses.source.missing')
        )}
      </p>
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
                  <Entry entry={entry} texts={byId} sourceUrl={sourceUrl} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {texts.length > 0 ? (
        <section aria-labelledby="licenses-texts" className="mt-10" data-slot="shared-texts">
          <h2 id="licenses-texts" className="text-lg font-semibold">
            {t('licenses.texts.title')}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t('licenses.texts.intro')}</p>
          <ul className="mt-4 flex flex-col gap-4">
            {texts.map((text) => (
              <li key={text.id}>
                <Shared text={text} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}

function textName(t: ReturnType<typeof useT<'privacy'>>, text: SharedText): string {
  return text.of > 1 ? t('licenses.texts.nameNth', { license: text.license, ordinal: text.ordinal, of: text.of }) : t('licenses.texts.name', { license: text.license });
}

function Disclosure({ name, children }: { name: string; children: ReactNode }) {
  const t = useT('privacy');
  return (
    <details className="group mt-3" data-slot="license-text">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-md text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none rtl:-scale-x-100" aria-hidden />
        {t('licenses.showText')}
        <span className="sr-only"> {t('licenses.showTextOf', { name })}</span>
      </summary>
      <div className="mt-3 flex flex-col gap-4">{children}</div>
    </details>
  );
}

function Text({ caption, text }: { caption: string; text: string }) {
  return (
    <figure className="flex flex-col gap-1.5">
      <figcaption className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{caption}</figcaption>
      <pre className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" tabIndex={0}>
        {text}
      </pre>
    </figure>
  );
}

function Shared({ text }: { text: SharedText }) {
  const t = useT('privacy');
  const name = textName(t, text);
  return (
    <article id={text.id} aria-labelledby={`${text.id}-title`} data-slot="shared-text" className="rounded-xl border p-4">
      <h3 id={`${text.id}-title`} className="font-mono text-sm font-semibold">
        {name}
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">{t('licenses.texts.usedBy', { count: text.usedBy.length, names: text.usedBy.join(', ') })}</p>
      <Disclosure name={name}>
        <Text caption={t('licenses.texts.withoutCopyright')} text={text.text} />
      </Disclosure>
    </article>
  );
}

const LINK = 'w-fit text-xs underline underline-offset-2 [overflow-wrap:anywhere] hover:text-foreground';

function Entry({ entry, texts, sourceUrl }: { entry: LicenseEntry; texts: ReadonlyMap<string, SharedText>; sourceUrl: string | null }) {
  const t = useT('privacy');
  const what = entry.textKey ? t(`licenses.${entry.textKey}.what`) : entry.what;
  const note = entry.textKey ? t(`licenses.${entry.textKey}.note`) : entry.note;
  // The app's own entry, and the templates (ours too), point at this site's source repository.
  const ours = entry.textKey === 'app' || entry.textKey === 'templates';
  const source = ours ? (sourceUrl ? [sourceUrl] : []) : entry.source;
  const titleId = `license-${entry.id}`;
  return (
    <article aria-labelledby={titleId} data-slot="license-entry" data-package={entry.name} data-missing={entry.notices === null} className="rounded-xl border p-4">
      <h3 id={titleId} className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">
        {entry.name}
      </h3>
      {what ? <p className="mt-1 text-sm text-muted-foreground">{what}</p> : null}
      <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
        {entry.version ? (
          <>
            <dt className="text-muted-foreground">{t('licenses.fields.version')}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">{entry.version}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">{t('licenses.fields.license')}</dt>
        <dd className="min-w-0 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{entry.license}</dd>
        {entry.declared ? (
          <>
            <dt className="text-muted-foreground">{t('licenses.fields.declared')}</dt>
            <dd className="min-w-0 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{entry.declared}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">{t('licenses.fields.copyright')}</dt>
        <dd className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{entry.copyright || t('licenses.noCopyright')}</dd>
        <dt className="text-muted-foreground">{t('licenses.fields.source')}</dt>
        <dd className="flex min-w-0 flex-col gap-0.5">
          {source.length === 0 && ours ? <span data-slot="source-missing">{t('licenses.source.missing')}</span> : null}
          {source.map((url) => (
            <a key={url} href={url} rel="noopener noreferrer" className={LINK}>
              {url}
            </a>
          ))}
        </dd>
        {entry.links.length > 0 ? (
          <>
            <dt className="text-muted-foreground">{t('licenses.fields.links')}</dt>
            <dd className="flex min-w-0 flex-col gap-0.5">
              {entry.links.map((url) => (
                <a key={url} href={url} rel="noopener noreferrer" className={LINK}>
                  {url}
                </a>
              ))}
            </dd>
          </>
        ) : null}
        {note ? (
          <>
            <dt className="text-muted-foreground">{t('licenses.fields.note')}</dt>
            <dd className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{note}</dd>
          </>
        ) : null}
      </dl>
      {entry.notices === null ? (
        <p data-slot="license-missing" className="mt-3 flex items-center gap-1.5 text-sm font-medium">
          <CircleAlert className="size-4 shrink-0" aria-hidden />
          {t('licenses.missing')}
        </p>
      ) : entry.notices.length > 0 ? (
        <Disclosure name={entry.name}>
          {entry.notices.map((notice) => {
            const shared = notice.textId ? texts.get(notice.textId) : undefined;
            if (shared) {
              return (
                <p key={notice.file} className="text-sm" data-slot="shared-text-link">
                  <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{notice.file}</span>
                  <br />
                  {t('licenses.sharedText')}{' '}
                  <a href={`#${shared.id}`} className="underline underline-offset-2 hover:text-foreground">
                    {textName(t, shared)}
                  </a>
                </p>
              );
            }
            return <Text key={notice.file} caption={notice.file} text={notice.text ?? ''} />;
          })}
        </Disclosure>
      ) : null}
    </article>
  );
}
