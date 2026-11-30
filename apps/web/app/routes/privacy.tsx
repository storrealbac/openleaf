import { useT } from '@lib/i18n';
import { Check } from 'lucide-react';
import type { MetaArgs } from 'react-router';
import { publicCatalogsOf, publicI18n } from '../features/public/i18n';

export function meta({ matches }: MetaArgs) {
  const data = publicCatalogsOf(matches);
  if (!data) return [];
  const t = publicI18n(data).getFixedT(null, 'privacy');
  return [{ title: t('meta.title') }, { name: 'description', content: t('meta.description') }];
}

const SUMMARY = ['summary.local', 'summary.google', 'summary.relay', 'summary.tracking'] as const;

/**
 * The page's sections, in order: each a title and its paragraphs, and at most one list, shown after the
 * paragraphs in `paragraphs` and before those in `after`. The page is a public statement: every sentence
 * in its texts must stay true of the code, so a change to what the app stores or sends changes them too.
 * `personal`: the settings file in the app's hidden folder in the user's Google Drive (M4g, Task 6).
 */
const SECTIONS = [
  { id: 'documents', title: 'documents.title', paragraphs: ['documents.p1', 'documents.p2'] },
  { id: 'google', title: 'google.title', paragraphs: ['google.p1', 'google.p2', 'google.p3'] },
  { id: 'sharing', title: 'sharing.title', paragraphs: ['sharing.p1', 'sharing.p2', 'sharing.p3'] },
  { id: 'review', title: 'review.title', paragraphs: ['review.p1', 'review.p2'] },
  { id: 'references', title: 'references.title', paragraphs: ['references.p1', 'references.p2'] },
  { id: 'spelling', title: 'spelling.title', paragraphs: ['spelling.p1', 'spelling.p2'] },
  { id: 'personal', title: 'personal.title', paragraphs: ['personal.p1'] },
  { id: 'files', title: 'files.title', paragraphs: ['files.p1', 'files.p2'] },
  { id: 'storage', title: 'storage.title', paragraphs: ['storage.p1', 'storage.p2'] },
  { id: 'hosting', title: 'hosting.title', paragraphs: ['hosting.p1'] },
  {
    id: 'services',
    title: 'services.title',
    paragraphs: ['services.p1'],
    list: ['services.list.google', 'services.list.zotero'],
    after: ['services.p2'],
  },
] as const;

const PARAGRAPH = 'mt-2 text-sm leading-relaxed text-foreground/85';

export default function Privacy() {
  const t = useT('privacy');
  return (
    <main id="main" className="mx-auto w-full max-w-2xl flex-1 px-4 py-12">
      <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
      <p className="mt-3 text-sm text-muted-foreground">{t('scope')}</p>
      <section aria-labelledby="summary" className="mt-8 rounded-xl border bg-muted/30 p-5">
        <h2 id="summary" className="text-sm font-semibold">
          {t('summary.title')}
        </h2>
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {SUMMARY.map((k) => (
            <li key={k} className="flex gap-2">
              <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
              {t(k)}
            </li>
          ))}
        </ul>
      </section>
      {SECTIONS.map((s) => (
        <section key={s.id} aria-labelledby={`privacy-${s.id}`} className="mt-8">
          <h2 id={`privacy-${s.id}`} className="text-base font-semibold">
            {t(s.title)}
          </h2>
          {s.paragraphs.map((p) => (
            <p key={p} className={PARAGRAPH}>
              {t(p)}
            </p>
          ))}
          {'list' in s ? (
            <ul className="mt-2 flex list-disc flex-col gap-1 ps-5 text-sm leading-relaxed text-foreground/85">
              {s.list.map((k) => (
                <li key={k}>{t(k)}</li>
              ))}
            </ul>
          ) : null}
          {'after' in s
            ? s.after.map((p) => (
                <p key={p} className={PARAGRAPH}>
                  {t(p)}
                </p>
              ))
            : null}
        </section>
      ))}
    </main>
  );
}
