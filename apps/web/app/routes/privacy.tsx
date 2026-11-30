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

// `personal`: the settings file in the app's hidden folder in the user's Google Drive (M4g, Task 6).
const SECTIONS = ['documents', 'files', 'account', 'storage', 'personal', 'hosting'] as const;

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
          {(['documents', 'account', 'files'] as const).map((k) => (
            <li key={k} className="flex gap-2">
              <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
              {t(`summary.${k}`)}
            </li>
          ))}
        </ul>
      </section>
      {SECTIONS.map((k) => (
        <section key={k} aria-labelledby={`privacy-${k}`} className="mt-8">
          <h2 id={`privacy-${k}`} className="text-base font-semibold">
            {t(`${k}.title`)}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-foreground/85">{t(`${k}.body`)}</p>
          {k === 'files' ? <p className="mt-2 text-sm leading-relaxed text-foreground/85">{t('files.cache')}</p> : null}
        </section>
      ))}
    </main>
  );
}
