import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import {
  ArrowLeftRight,
  ArrowRight,
  BookMarked,
  ClipboardPaste,
  Cloud,
  Cpu,
  FileArchive,
  FolderSearch,
  Heading,
  HistoryIcon,
  Infinity as InfinityIcon,
  Keyboard,
  LayoutTemplate,
  MapPin,
  MessageSquare,
  MessagesSquare,
  Scale,
  Share2,
  Sigma,
  SpellCheck,
  TextCursorInput,
  Users,
  WholeWord,
  Zap,
} from 'lucide-react';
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

/**
 * What the app does, in four groups: each group a heading (`features.groups.<group>` in
 * landing.json), each item a title and a sentence or two (`features.<key>`). Name only what the
 * app has, and nothing about data or accounts that the Privacy page does not say.
 */
const GROUPS = [
  {
    group: 'write',
    items: [
      { key: 'visual', icon: <Heading aria-hidden /> },
      { key: 'paste', icon: <ClipboardPaste aria-hidden /> },
      { key: 'completion', icon: <TextCursorInput aria-hidden /> },
      { key: 'symbols', icon: <Sigma aria-hidden /> },
      { key: 'spelling', icon: <SpellCheck aria-hidden /> },
      { key: 'keys', icon: <Keyboard aria-hidden /> },
    ],
  },
  {
    group: 'compile',
    items: [
      { key: 'local', icon: <Cpu aria-hidden /> },
      { key: 'engines', icon: <InfinityIcon aria-hidden /> },
      { key: 'errors', icon: <MapPin aria-hidden /> },
      { key: 'autoCompile', icon: <Zap aria-hidden /> },
      { key: 'syncTex', icon: <ArrowLeftRight aria-hidden /> },
      { key: 'wordCount', icon: <WholeWord aria-hidden /> },
    ],
  },
  {
    group: 'together',
    items: [
      { key: 'drive', icon: <Cloud aria-hidden /> },
      { key: 'share', icon: <Share2 aria-hidden /> },
      { key: 'live', icon: <Users aria-hidden /> },
      { key: 'review', icon: <MessageSquare aria-hidden /> },
      { key: 'chat', icon: <MessagesSquare aria-hidden /> },
      { key: 'history', icon: <HistoryIcon aria-hidden /> },
    ],
  },
  {
    group: 'organize',
    items: [
      { key: 'projects', icon: <FolderSearch aria-hidden /> },
      { key: 'templates', icon: <LayoutTemplate aria-hidden /> },
      { key: 'zip', icon: <FileArchive aria-hidden /> },
      { key: 'zotero', icon: <BookMarked aria-hidden /> },
    ],
  },
] as const;

const NOTES = ['firstVisit', 'storage', 'account', 'desktop'] as const;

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
        <div className="mx-auto flex max-w-5xl flex-col gap-12 px-4 py-14">
          <h2 id="features" className="text-lg font-semibold">
            {t('features.title')}
          </h2>
          {GROUPS.map(({ group, items }) => (
            <section key={group} aria-labelledby={`features-${group}`}>
              <h3 id={`features-${group}`} className="mb-6 text-base font-semibold">
                {t(`features.groups.${group}`)}
              </h3>
              <ul className="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
                {items.map((f) => (
                  <Feature key={f.key} icon={f.icon} title={t(`features.${f.key}.title`)} body={t(`features.${f.key}.body`)} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      </section>
      <section aria-labelledby="notes" className="mx-auto max-w-5xl px-4 pt-12">
        <h2 id="notes" className="mb-6 text-lg font-semibold">
          {t('notes.title')}
        </h2>
        <ul className="grid gap-4 text-sm text-muted-foreground md:grid-cols-2">
          {NOTES.map((note) => (
            <li key={note} className="rounded-lg border p-4">
              {t(`notes.${note}`)}
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="free" className="mx-auto max-w-5xl px-4 py-12">
        <div className="flex gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background text-foreground [&>svg]:size-4">
            <Scale aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <h2 id="free" className="text-lg font-semibold">
              {t('free.title')}
            </h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              {t('free.body')}{' '}
              <Link to={pathInLanguage('/licenses', language)} className="text-foreground underline underline-offset-4 hover:no-underline">
                {t('free.licenses')}
              </Link>
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}

function Feature({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background text-foreground [&>svg]:size-4">{icon}</span>
      <div className="flex flex-col gap-1">
        <h4 className="text-sm font-medium">{title}</h4>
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
