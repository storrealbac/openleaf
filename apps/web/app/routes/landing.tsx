import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { ArrowRight } from 'lucide-react';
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
 * Why someone would use it, in three short points (`why.<key>` in landing.json). Name only what
 * the app has, and nothing about data or accounts that the Privacy page does not say.
 */
const WHY = ['timeout', 'live', 'yours'] as const;

export default function Landing() {
  const t = useT('landing');
  const { pathname } = useLocation();
  const language = languageOfPath(pathname);
  return (
    <main id="main" className="flex-1">
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 pt-16 pb-20 md:pt-24 lg:grid-cols-[1fr_1.05fr]">
        <div className="flex flex-col items-start gap-6">
          <h1 className="text-4xl leading-[1.05] font-semibold tracking-tight text-balance md:text-6xl">{t('hero.title')}</h1>
          <p className="max-w-lg text-lg text-pretty text-muted-foreground">{t('hero.subtitle')}</p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <Button size="lg" nativeButton={false} render={<Link to="/projects" />}>
              {t('hero.start')}
              <ArrowRight className="rtl:rotate-180" aria-hidden />
            </Button>
            <Link to={pathInLanguage('/privacy', language)} className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
              {t('hero.privacy')}
            </Link>
          </div>
          <p className="text-sm text-muted-foreground">{t('hero.note')}</p>
        </div>
        <Preview />
      </section>

      <section aria-labelledby="why" className="border-t">
        <div className="mx-auto max-w-6xl px-4 py-16">
          <h2 id="why" className="sr-only">
            {t('why.title')}
          </h2>
          <ul className="grid gap-10 md:grid-cols-3">
            {WHY.map((key) => (
              <li key={key} className="flex flex-col gap-2">
                <h3 className="text-lg font-semibold tracking-tight">{t(`why.${key}.title`)}</h3>
                <p className="text-pretty text-muted-foreground">{t(`why.${key}.body`)}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </main>
  );
}

/** One line of the drawn source: [text, tone] pieces. */
type Code = readonly (readonly [string, 'cmd' | 'arg' | 'text' | 'math' | 'comment'])[];

const SOURCE: readonly Code[] = [
  [
    ['\\documentclass', 'cmd'],
    ['{article}', 'arg'],
  ],
  [
    ['\\usepackage', 'cmd'],
    ['{amsmath}', 'arg'],
  ],
  [],
  [
    ['\\begin', 'cmd'],
    ['{document}', 'arg'],
  ],
  [
    ['\\section', 'cmd'],
    ['{Puffins}', 'arg'],
  ],
  [['A colony grows as', 'text']],
  [
    ['\\[ ', 'math'],
    ['N(t) = N_0 e^{rt}', 'math'],
    [' \\]', 'math'],
  ],
  [['% r: growth rate', 'comment']],
  [
    ['\\end', 'cmd'],
    ['{document}', 'arg'],
  ],
];

const TONE: Record<Code[number][1], string> = {
  cmd: 'text-sky-700 dark:text-sky-400',
  arg: 'text-violet-700 dark:text-violet-400',
  text: 'text-foreground',
  math: 'text-amber-700 dark:text-amber-400',
  comment: 'text-muted-foreground italic',
};

/** The drawing's own text: an example document, the same in every language. */
const DRAWN = {
  file: 'main.tex',
  cursor: 'Bea',
  heading: '1\u2002Puffins',
  line: 'A colony grows as',
  math: ['N(t) = N', '0', '\u2009e', 'rt'],
} as const;

/** A drawing of the editor: source on the left, the PDF page on the right, a collaborator's cursor. Decorative. */
function Preview() {
  const bar = (w: string) => <span className="block h-1.5 rounded-full bg-neutral-800/25" style={{ width: w }} />;
  return (
    <div aria-hidden dir="ltr" className="relative">
      <div className="overflow-hidden rounded-2xl border bg-background shadow-xl">
        <div className="flex h-10 items-center gap-3 border-b bg-muted/50 px-4">
          <div className="flex gap-1.5">
            <span className="size-2.5 rounded-full bg-muted-foreground/30" />
            <span className="size-2.5 rounded-full bg-muted-foreground/30" />
            <span className="size-2.5 rounded-full bg-muted-foreground/30" />
          </div>
          <span className="rounded-md border bg-background px-2 py-0.5 font-mono text-[11px] text-muted-foreground">{DRAWN.file}</span>
          <span className="ms-auto flex -space-x-1.5">
            <span className="flex size-5 items-center justify-center rounded-full bg-sky-700 text-[9px] font-semibold text-white ring-2 ring-background">A</span>
            <span className="flex size-5 items-center justify-center rounded-full bg-rose-700 text-[9px] font-semibold text-white ring-2 ring-background">B</span>
          </span>
        </div>
        <div className="grid grid-cols-[1.1fr_1fr]">
          <pre className="relative overflow-hidden border-e p-4 font-mono text-[11px] leading-[1.7] sm:text-xs">
            {SOURCE.map((line, i) => (
              <div key={i} className="flex gap-3 whitespace-pre">
                <span className="w-4 shrink-0 text-end text-muted-foreground/60 select-none">{i + 1}</span>
                <span>
                  {line.map(([text, tone], j) => (
                    <span key={j} className={TONE[tone]}>
                      {text}
                    </span>
                  ))}
                  {i === 5 && (
                    <span className="relative ms-0.5 inline-block h-3.5 w-0.5 translate-y-0.5 bg-rose-700">
                      <span className="absolute -top-4 start-0 rounded-sm bg-rose-700 px-1 font-sans text-[9px] leading-tight text-white">{DRAWN.cursor}</span>
                    </span>
                  )}
                </span>
              </div>
            ))}
          </pre>
          <div className="bg-muted/60 p-4">
            <div className="flex aspect-[1/1.25] flex-col gap-2 rounded-sm bg-white p-4 font-serif text-neutral-900 shadow-md">
              <span className="text-[13px] font-bold">{DRAWN.heading}</span>
              <span className="text-[10px] leading-snug">{DRAWN.line}</span>
              <span className="my-1 text-center text-[12px] italic">
                {DRAWN.math[0]}
                <sub className="text-[8px]">{DRAWN.math[1]}</sub>
                {DRAWN.math[2]}
                <sup className="text-[8px]">{DRAWN.math[3]}</sup>
              </span>
              {bar('94%')}
              {bar('88%')}
              {bar('91%')}
              {bar('62%')}
              <span className="mt-auto text-center text-[9px] text-neutral-500">1</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
