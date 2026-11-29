// The namespaces and the catalogs' types. No catalog is imported here at run
// time: the app fetches them one at a time (lazy.ts), and only the
// `@lib/i18n/bundled` entry (bundled.ts) imports them all, for tests, stories
// and build-time prerendering.
// Adding a namespace: add its JSON file in every language, then add it to
// `namespaces`, to `Resources` below, and to the imports in bundled.ts.
import type enCommon from '../locales/en/common.json';
import type enProjects from '../locales/en/projects.json';
import type enFiles from '../locales/en/files.json';
import type enEditor from '../locales/en/editor.json';
import type enCompile from '../locales/en/compile.json';
import type enPdf from '../locales/en/pdf.json';
import type enSelftest from '../locales/en/selftest.json';
import type enLanding from '../locales/en/landing.json';
import type enPrivacy from '../locales/en/privacy.json';

/** Namespaces, one JSON file each under locales/<language>/. */
export const namespaces = ['common', 'projects', 'files', 'editor', 'compile', 'pdf', 'selftest', 'landing', 'privacy'] as const;
export type Namespace = (typeof namespaces)[number];

/** The shape of the English catalogs: the source of truth for keys and types. */
export interface Resources {
  common: typeof enCommon;
  projects: typeof enProjects;
  files: typeof enFiles;
  editor: typeof enEditor;
  compile: typeof enCompile;
  pdf: typeof enPdf;
  selftest: typeof enSelftest;
  landing: typeof enLanding;
  privacy: typeof enPrivacy;
}

/** One language's catalogs, by namespace (all of them or some). */
export type Catalogs = Readonly<Partial<Record<Namespace, Readonly<Record<string, unknown>>>>>;
