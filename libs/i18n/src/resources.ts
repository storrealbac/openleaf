// Every catalog, imported statically: for a synchronous start (tests, stories,
// prerendering). The app loads catalogs one at a time instead (see lazy.ts);
// a bundler drops these imports when nothing uses `bundledResources`.
// Adding a namespace: add its JSON file in every language, then add it to
// `namespaces` and to the imports below.
import type { Language } from './languages';
import enCommon from '../locales/en/common.json';
import enProjects from '../locales/en/projects.json';
import enFiles from '../locales/en/files.json';
import enEditor from '../locales/en/editor.json';
import enCompile from '../locales/en/compile.json';
import enPdf from '../locales/en/pdf.json';
import enSelftest from '../locales/en/selftest.json';
import enLanding from '../locales/en/landing.json';
import enPrivacy from '../locales/en/privacy.json';
import esCommon from '../locales/es/common.json';
import esProjects from '../locales/es/projects.json';
import esFiles from '../locales/es/files.json';
import esEditor from '../locales/es/editor.json';
import esCompile from '../locales/es/compile.json';
import esPdf from '../locales/es/pdf.json';
import esSelftest from '../locales/es/selftest.json';
import esLanding from '../locales/es/landing.json';
import esPrivacy from '../locales/es/privacy.json';
import deCommon from '../locales/de/common.json';
import deProjects from '../locales/de/projects.json';
import deFiles from '../locales/de/files.json';
import deEditor from '../locales/de/editor.json';
import deCompile from '../locales/de/compile.json';
import dePdf from '../locales/de/pdf.json';
import deSelftest from '../locales/de/selftest.json';
import deLanding from '../locales/de/landing.json';
import dePrivacy from '../locales/de/privacy.json';
import frCommon from '../locales/fr/common.json';
import frProjects from '../locales/fr/projects.json';
import frFiles from '../locales/fr/files.json';
import frEditor from '../locales/fr/editor.json';
import frCompile from '../locales/fr/compile.json';
import frPdf from '../locales/fr/pdf.json';
import frSelftest from '../locales/fr/selftest.json';
import frLanding from '../locales/fr/landing.json';
import frPrivacy from '../locales/fr/privacy.json';

/** Namespaces, one JSON file each under locales/<language>/. */
export const namespaces = ['common', 'projects', 'files', 'editor', 'compile', 'pdf', 'selftest', 'landing', 'privacy'] as const;
export type Namespace = (typeof namespaces)[number];

/** The English catalogs; their shape is the source of truth for keys and types. */
export const englishResources = {
  common: enCommon,
  projects: enProjects,
  files: enFiles,
  editor: enEditor,
  compile: enCompile,
  pdf: enPdf,
  selftest: enSelftest,
  landing: enLanding,
  privacy: enPrivacy,
};
export type Resources = typeof englishResources;

type Catalog = Record<string, unknown>;

/** Every catalog, for a synchronous start. */
export const bundledResources: Readonly<Record<Language, Readonly<Record<Namespace, Catalog>>>> = {
  en: englishResources,
  es: { common: esCommon, projects: esProjects, files: esFiles, editor: esEditor, compile: esCompile, pdf: esPdf, selftest: esSelftest, landing: esLanding, privacy: esPrivacy },
  de: { common: deCommon, projects: deProjects, files: deFiles, editor: deEditor, compile: deCompile, pdf: dePdf, selftest: deSelftest, landing: deLanding, privacy: dePrivacy },
  fr: { common: frCommon, projects: frProjects, files: frFiles, editor: frEditor, compile: frCompile, pdf: frPdf, selftest: frSelftest, landing: frLanding, privacy: frPrivacy },
};
