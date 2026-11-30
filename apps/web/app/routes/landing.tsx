import { useT } from "@lib/i18n";
import { Button } from "@lib/ui";
import {
  ArrowLeftRight,
  ArrowRight,
  BookMarked,
  Check,
  ClipboardPaste,
  Cloud,
  Cpu,
  Download,
  FileArchive,
  FolderSearch,
  HardDrive,
  Heading,
  HistoryIcon,
  Infinity as InfinityIcon,
  Keyboard,
  LayoutTemplate,
  Leaf,
  MapPin,
  MessageSquare,
  MessagesSquare,
  Monitor,
  Scale,
  Share2,
  Sigma,
  SpellCheck,
  TextCursorInput,
  UserRound,
  Users,
  WholeWord,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link, useLocation, type MetaArgs } from "react-router";
import { publicCatalogsOf, publicI18n } from "../features/public/i18n";
import { languageOfPath, pathInLanguage } from "../state/language";

export function meta({ matches }: MetaArgs) {
  const data = publicCatalogsOf(matches);
  if (!data) return [];
  const t = publicI18n(data).getFixedT(null, "landing");
  return [
    { title: t("meta.title") },
    { name: "description", content: t("meta.description") },
  ];
}

/** The three things that set the app apart, shown large under the hero (`features.<key>` in landing.json). */
const PILLARS = [
  { key: "local", icon: <Cpu aria-hidden /> },
  { key: "live", icon: <Users aria-hidden /> },
  { key: "drive", icon: <Cloud aria-hidden /> },
] as const;

/**
 * The rest of what the app does, in four groups: each group a heading (`features.groups.<group>` in
 * landing.json), each item a title and a sentence or two (`features.<key>`). Name only what the
 * app has, and nothing about data or accounts that the Privacy page does not say.
 */
const GROUPS = [
  {
    group: "write",
    items: [
      { key: "visual", icon: <Heading aria-hidden /> },
      { key: "paste", icon: <ClipboardPaste aria-hidden /> },
      { key: "completion", icon: <TextCursorInput aria-hidden /> },
      { key: "symbols", icon: <Sigma aria-hidden /> },
      { key: "spelling", icon: <SpellCheck aria-hidden /> },
      { key: "keys", icon: <Keyboard aria-hidden /> },
    ],
  },
  {
    group: "compile",
    items: [
      { key: "engines", icon: <InfinityIcon aria-hidden /> },
      { key: "errors", icon: <MapPin aria-hidden /> },
      { key: "autoCompile", icon: <Zap aria-hidden /> },
      { key: "syncTex", icon: <ArrowLeftRight aria-hidden /> },
      { key: "wordCount", icon: <WholeWord aria-hidden /> },
    ],
  },
  {
    group: "together",
    items: [
      { key: "share", icon: <Share2 aria-hidden /> },
      { key: "review", icon: <MessageSquare aria-hidden /> },
      { key: "chat", icon: <MessagesSquare aria-hidden /> },
      { key: "history", icon: <HistoryIcon aria-hidden /> },
    ],
  },
  {
    group: "organize",
    items: [
      { key: "projects", icon: <FolderSearch aria-hidden /> },
      { key: "templates", icon: <LayoutTemplate aria-hidden /> },
      { key: "zip", icon: <FileArchive aria-hidden /> },
      { key: "zotero", icon: <BookMarked aria-hidden /> },
    ],
  },
] as const;

const POINTS = ["noAccount", "local", "noLimit"] as const;

const NOTES = [
  { key: "firstVisit", icon: <Download aria-hidden /> },
  { key: "storage", icon: <HardDrive aria-hidden /> },
  { key: "account", icon: <UserRound aria-hidden /> },
  { key: "desktop", icon: <Monitor aria-hidden /> },
] as const;

const ICON_TILE =
  "flex shrink-0 items-center justify-center rounded-lg border bg-background text-emerald-700 shadow-xs dark:text-emerald-400";

export default function Landing() {
  const t = useT("landing");
  const { pathname } = useLocation();
  const language = languageOfPath(pathname);
  return (
    <main id="main" className="flex-1">
      <section className="relative overflow-hidden border-b">
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute inset-0 bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:40px_40px] opacity-40 [mask-image:radial-gradient(ellipse_70%_60%_at_50%_0%,black,transparent)]" />
          <div className="absolute -top-40 start-1/2 h-[28rem] w-[56rem] -translate-x-1/2 rounded-full bg-emerald-400/15 blur-3xl rtl:translate-x-1/2 dark:bg-emerald-500/10" />
        </div>
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 pt-16 pb-20 md:pt-24 md:pb-28 lg:grid-cols-[1fr_1.05fr]">
          <div className="flex flex-col items-start gap-6">
            <span className="inline-flex items-center gap-2 rounded-full border bg-background/80 px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs backdrop-blur">
              <Leaf
                className="size-3.5 text-emerald-600 dark:text-emerald-400"
                aria-hidden
              />
              {t("hero.eyebrow")}
            </span>
            <h1 className="text-4xl leading-[1.05] font-semibold tracking-tight text-balance md:text-6xl">
              {t("hero.title")}
            </h1>
            <p className="max-w-xl text-lg text-pretty text-muted-foreground">
              {t("hero.subtitle")}
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                size="lg"
                nativeButton={false}
                render={<Link to="/projects" />}
              >
                {t("hero.start")}
                <ArrowRight className="rtl:rotate-180" aria-hidden />
              </Button>
              <Button
                size="lg"
                variant="outline"
                nativeButton={false}
                render={<Link to={pathInLanguage("/privacy", language)} />}
              >
                {t("hero.privacy")}
              </Button>
            </div>
            <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
              {POINTS.map((p) => (
                <li key={p} className="flex items-center gap-1.5">
                  <Check
                    className="size-4 text-emerald-600 dark:text-emerald-400"
                    aria-hidden
                  />
                  {t(`hero.points.${p}`)}
                </li>
              ))}
            </ul>
          </div>
          <Preview />
        </div>
      </section>

      <section
        aria-labelledby="features"
        className="mx-auto max-w-6xl px-4 py-20"
      >
        <h2 id="features" className="text-3xl font-semibold tracking-tight">
          {t("features.title")}
        </h2>
        <ul className="mt-10 grid gap-4 md:grid-cols-3">
          {PILLARS.map((p) => (
            <li
              key={p.key}
              className="flex flex-col gap-4 rounded-2xl border bg-card p-6 shadow-xs"
            >
              <span className={`${ICON_TILE} size-10 [&>svg]:size-5`}>
                {p.icon}
              </span>
              <h3 className="text-base font-semibold">
                {t(`features.${p.key}.title`)}
              </h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t(`features.${p.key}.body`)}
              </p>
            </li>
          ))}
        </ul>
        <div className="mt-16 flex flex-col divide-y border-y">
          {GROUPS.map(({ group, items }) => (
            <section
              key={group}
              aria-labelledby={`features-${group}`}
              className="grid gap-6 py-10 md:grid-cols-[12rem_1fr]"
            >
              <h3
                id={`features-${group}`}
                className="text-sm font-semibold tracking-wide text-muted-foreground uppercase"
              >
                {t(`features.groups.${group}`)}
              </h3>
              <ul className="grid gap-x-8 gap-y-7 sm:grid-cols-2">
                {items.map((f) => (
                  <Feature
                    key={f.key}
                    icon={f.icon}
                    title={t(`features.${f.key}.title`)}
                    body={t(`features.${f.key}.body`)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      </section>

      <section aria-labelledby="notes" className="border-y bg-muted/40">
        <div className="mx-auto max-w-6xl px-4 py-16">
          <h2 id="notes" className="text-2xl font-semibold tracking-tight">
            {t("notes.title")}
          </h2>
          <ul className="mt-8 grid gap-4 md:grid-cols-2">
            {NOTES.map((n) => (
              <li
                key={n.key}
                className="flex gap-4 rounded-xl border bg-background p-5 text-sm leading-relaxed text-muted-foreground"
              >
                <span className={`${ICON_TILE} size-8 [&>svg]:size-4`}>
                  {n.icon}
                </span>
                <p>{t(`notes.${n.key}`)}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="cta" className="mx-auto max-w-6xl px-4 py-20">
        <div className="relative overflow-hidden rounded-3xl bg-primary px-6 py-14 text-center text-primary-foreground md:px-12">
          <div
            aria-hidden
            className="pointer-events-none absolute -bottom-24 start-1/2 h-64 w-[40rem] -translate-x-1/2 rounded-full bg-emerald-400/25 blur-3xl rtl:translate-x-1/2"
          />
          <h2
            id="cta"
            className="relative text-3xl font-semibold tracking-tight text-balance"
          >
            {t("cta.title")}
          </h2>
          <p className="relative mx-auto mt-3 max-w-xl text-pretty opacity-80">
            {t("cta.body")}
          </p>
          <Button
            size="lg"
            variant="secondary"
            className="relative mt-8"
            nativeButton={false}
            render={<Link to="/projects" />}
          >
            {t("hero.start")}
            <ArrowRight className="rtl:rotate-180" aria-hidden />
          </Button>
        </div>
      </section>

      <section aria-labelledby="free" className="mx-auto max-w-6xl px-4 pb-16">
        <div className="flex gap-4">
          <span className={`${ICON_TILE} size-10 [&>svg]:size-5`}>
            <Scale aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <h2 id="free" className="text-lg font-semibold">
              {t("free.title")}
            </h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              {t("free.body")}{" "}
              <Link
                to={pathInLanguage("/licenses", language)}
                className="text-foreground underline underline-offset-4 hover:no-underline"
              >
                {t("free.licenses")}
              </Link>
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}

function Feature({
  icon,
  title,
  body,
}: {
  icon: ReactNode;
  title: string;
  body: string;
}) {
  return (
    <li className="flex gap-3">
      <span className={`${ICON_TILE} size-8 [&>svg]:size-4`}>{icon}</span>
      <div className="flex flex-col gap-1">
        <h4 className="text-sm font-medium">{title}</h4>
        <p className="text-sm leading-relaxed text-muted-foreground">{body}</p>
      </div>
    </li>
  );
}

/** One line of the drawn source: [text, tone] pieces. */
type Code = readonly (readonly [
  string,
  "cmd" | "arg" | "text" | "math" | "comment",
])[];

const SOURCE: readonly Code[] = [
  [
    ["\\documentclass", "cmd"],
    ["{article}", "arg"],
  ],
  [
    ["\\usepackage", "cmd"],
    ["{amsmath}", "arg"],
  ],
  [],
  [
    ["\\begin", "cmd"],
    ["{document}", "arg"],
  ],
  [
    ["\\section", "cmd"],
    ["{Puffins}", "arg"],
  ],
  [["A colony grows as", "text"]],
  [
    ["\\[ ", "math"],
    ["N(t) = N_0 e^{rt}", "math"],
    [" \\]", "math"],
  ],
  [["% r: growth rate", "comment"]],
  [
    ["\\end", "cmd"],
    ["{document}", "arg"],
  ],
];

const TONE: Record<Code[number][1], string> = {
  cmd: "text-sky-700 dark:text-sky-400",
  arg: "text-emerald-700 dark:text-emerald-400",
  text: "text-foreground",
  math: "text-amber-700 dark:text-amber-400",
  comment: "text-muted-foreground italic",
};

/** The drawing's own text: an example document, the same in every language. */
const DRAWN = {
  file: "main.tex",
  cursor: "Bea",
  heading: "1\u2002Puffins",
  line: "A colony grows as",
  math: ["N(t) = N", "0", "\u2009e", "rt"],
} as const;

/** A drawing of the editor: source on the left, the PDF page on the right, a collaborator's cursor. Decorative. */
function Preview() {
  const bar = (w: string) => (
    <span
      className="block h-1.5 rounded-full bg-neutral-800/25"
      style={{ width: w }}
    />
  );
  return (
    <div aria-hidden dir="ltr" className="relative">
      <div className="absolute -inset-4 -z-10 rounded-[2rem] bg-gradient-to-br from-emerald-400/20 via-transparent to-sky-400/20 blur-2xl" />
      <div className="overflow-hidden rounded-2xl border bg-background shadow-2xl shadow-emerald-950/10">
        <div className="flex h-10 items-center gap-3 border-b bg-muted/50 px-4">
          <div className="flex gap-1.5">
            <span className="size-2.5 rounded-full bg-red-400/70" />
            <span className="size-2.5 rounded-full bg-amber-400/70" />
            <span className="size-2.5 rounded-full bg-emerald-400/70" />
          </div>
          <span className="rounded-md border bg-background px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
            {DRAWN.file}
          </span>
          <span className="ms-auto flex -space-x-1.5">
            <span className="flex size-5 items-center justify-center rounded-full bg-sky-500 text-[9px] font-semibold text-white ring-2 ring-background">
              A
            </span>
            <span className="flex size-5 items-center justify-center rounded-full bg-rose-500 text-[9px] font-semibold text-white ring-2 ring-background">
              B
            </span>
          </span>
        </div>
        <div className="grid grid-cols-[1.1fr_1fr]">
          <pre className="relative overflow-hidden border-e p-4 font-mono text-[11px] leading-[1.7] sm:text-xs">
            {SOURCE.map((line, i) => (
              <div key={i} className="flex gap-3 whitespace-pre">
                <span className="w-4 shrink-0 text-end text-muted-foreground/60 select-none">
                  {i + 1}
                </span>
                <span>
                  {line.map(([text, tone], j) => (
                    <span key={j} className={TONE[tone]}>
                      {text}
                    </span>
                  ))}
                  {i === 5 && (
                    <span className="relative ms-0.5 inline-block h-3.5 w-0.5 translate-y-0.5 bg-rose-500">
                      <span className="absolute -top-4 start-0 rounded-sm bg-rose-500 px-1 font-sans text-[9px] leading-tight text-white">
                        {DRAWN.cursor}
                      </span>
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
              {bar("94%")}
              {bar("88%")}
              {bar("91%")}
              {bar("62%")}
              <span className="mt-auto text-center text-[9px] text-neutral-500">
                1
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
