import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { ArrowRight, Cpu, FileArchive, Infinity as InfinityIcon, MapPin, Scale, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useLocation, type MetaArgs } from 'react-router';
import { publicCatalogsOf, publicI18n } from '../features/public/i18n';
import { languageOfPath, pathInLanguage } from '../state/language';

export function meta({ matches }: MetaArgs) {
  const data = publicCatalogsOf(matches);
  if (!data) return [];
  const t = publicI18n(data).getFixedT(null, 'landing');
  return [{ title: t('meta.title') }, { name: 'description', content: t('meta.description') }];
}

const FEATURES = [
  { key: 'local', icon: <Cpu aria-hidden /> },
  { key: 'engines', icon: <InfinityIcon aria-hidden /> },
  { key: 'errors', icon: <MapPin aria-hidden /> },
  { key: 'zip', icon: <FileArchive aria-hidden /> },
  { key: 'autoCompile', icon: <Zap aria-hidden /> },
  { key: 'free', icon: <Scale aria-hidden /> },
] as const;

export default function Landing() {
  const t = useT('landing');
  const { pathname } = useLocation();
  const language = languageOfPath(pathname);
  return (
    <main id="main" className="flex-1">
      <section className="mx-auto grid max-w-5xl items-center gap-10 px-4 py-16 md:grid-cols-[1.1fr_1fr] md:py-24">
        <div className="flex flex-col items-start gap-5">
          <h1 className="text-3xl font-semibold tracking-tight text-balance md:text-4xl">{t('hero.title')}</h1>
          <p className="max-w-prose text-base text-pretty text-muted-foreground">{t('hero.subtitle')}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="lg" nativeButton={false} render={<Link to="/projects" />}>
              {t('hero.start')}
              <ArrowRight className="rtl:rotate-180" aria-hidden />
            </Button>
            <Button size="lg" variant="outline" nativeButton={false} render={<Link to={pathInLanguage('/privacy', language)} />}>
              {t('hero.privacy')}
            </Button>
          </div>
        </div>
        <Preview />
      </section>
      <section aria-labelledby="features" className="border-t bg-muted/30">
        <div className="mx-auto max-w-5xl px-4 py-14">
          <h2 id="features" className="mb-8 text-lg font-semibold">
            {t('features.title')}
          </h2>
          <ul className="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <Feature key={f.key} icon={f.icon} title={t(`features.${f.key}.title`)} body={t(`features.${f.key}.body`)} />
            ))}
          </ul>
        </div>
      </section>
      <section className="mx-auto max-w-5xl px-4 py-12">
        <ul className="grid gap-4 text-sm text-muted-foreground md:grid-cols-3">
          <li className="rounded-lg border p-4">{t('notes.firstVisit')}</li>
          <li className="rounded-lg border p-4">{t('notes.storage')}</li>
          <li className="rounded-lg border p-4">{t('notes.desktop')}</li>
        </ul>
      </section>
    </main>
  );
}

function Feature({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background text-foreground [&>svg]:size-4">{icon}</span>
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-sm text-muted-foreground">{body}</p>
      </div>
    </li>
  );
}

/** A drawing of the editor: source on the left, the PDF page on the right. Decorative. */
function Preview() {
  const line = (w: string, tone = 'bg-muted-foreground/25') => <span className={`block h-2 rounded-full ${tone}`} style={{ width: w }} />;
  return (
    <div aria-hidden className="relative rounded-xl border bg-background shadow-sm">
      <div className="flex h-8 items-center gap-1.5 border-b px-3">
        <span className="size-2.5 rounded-full bg-muted-foreground/20" />
        <span className="size-2.5 rounded-full bg-muted-foreground/20" />
        <span className="size-2.5 rounded-full bg-muted-foreground/20" />
      </div>
      <div className="grid grid-cols-2">
        <div className="flex flex-col gap-2.5 border-e p-4 font-mono">
          {line('55%', 'bg-primary/40')}
          {line('70%')}
          {line('40%', 'bg-primary/40')}
          {line('85%')}
          {line('78%')}
          {line('62%')}
          {line('30%', 'bg-destructive/50')}
          {line('80%')}
          {line('66%')}
          {line('45%', 'bg-primary/40')}
        </div>
        <div className="bg-muted p-4">
          <div className="flex aspect-[1/1.3] flex-col gap-2 rounded-sm bg-white p-4 shadow-sm dark:bg-neutral-100">
            <span className="mx-auto mb-2 block h-2.5 w-1/2 rounded-full bg-neutral-800/70" />
            {['92%', '96%', '88%', '94%', '60%'].map((w) => (
              <span key={w} className="block h-1.5 rounded-full bg-neutral-800/30" style={{ width: w }} />
            ))}
            <span className="mt-2 block h-2 w-1/3 rounded-full bg-neutral-800/60" />
            {['95%', '90%', '93%', '70%'].map((w) => (
              <span key={w} className="block h-1.5 rounded-full bg-neutral-800/30" style={{ width: w }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
