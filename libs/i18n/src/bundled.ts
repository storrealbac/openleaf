// Every catalog of every language, imported statically, and an i18next instance
// built from them, ready synchronously. Entry `@lib/i18n/bundled`: for tests,
// stories and build-time prerendering only. Anything that imports this file
// bundles all the catalogs; the app's pages use `loadI18n` from `@lib/i18n`.
import type { i18n } from 'i18next';
import type { Language } from './languages';
import type { Catalogs, Namespace } from './resources';
import { createI18n, type LanguageDocument, type LanguageStorage } from './setup';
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

/** Every catalog, by language and namespace. */
export const bundledResources: Readonly<Record<Language, Readonly<Record<Namespace, Catalogs[Namespace]>>>> = {
  en: { common: enCommon, projects: enProjects, files: enFiles, editor: enEditor, compile: enCompile, pdf: enPdf, selftest: enSelftest, landing: enLanding, privacy: enPrivacy },
  es: { common: esCommon, projects: esProjects, files: esFiles, editor: esEditor, compile: esCompile, pdf: esPdf, selftest: esSelftest, landing: esLanding, privacy: esPrivacy },
  de: { common: deCommon, projects: deProjects, files: deFiles, editor: deEditor, compile: deCompile, pdf: dePdf, selftest: deSelftest, landing: deLanding, privacy: dePrivacy },
  fr: { common: frCommon, projects: frProjects, files: frFiles, editor: frEditor, compile: frCompile, pdf: frPdf, selftest: frSelftest, landing: frLanding, privacy: frPrivacy },
};

/** Some namespaces of one language, from the bundled catalogs (for a build-time loader). */
export function bundledCatalogs(language: Language, namespaces: readonly Namespace[]): Catalogs {
  return Object.fromEntries(namespaces.map((ns) => [ns, bundledResources[language][ns]]));
}

/**
 * An i18next instance with every catalog bundled, ready synchronously.
 * For tests, stories and prerendering a page in a known language. Does not
 * remember choices unless given a `storage`.
 */
export function initI18n(
  language: Language = 'en',
  options: { document?: LanguageDocument | null; storage?: LanguageStorage | null } = {},
): i18n {
  return createI18n(language, bundledResources, options);
}
