/*
 * What the "Licenses" page shows (routes/licenses.tsx): every notice the third-party code and
 * data the app ships asks to be shown.
 *
 * - The spell check's engine, what is compiled into it, and its five dictionaries: the list is
 *   @lib/spell-hunspell's SPELL_LICENSES, and each notice is the text of a file in that
 *   package's licenses/ folder, the one its tests compare with what the npm package ships.
 * - The Emacs key bindings: the MIT notice kept in libs/editor/src/emacs-commands.ts, read out
 *   of that file.
 *
 * The texts are read at build time with Vite's `?raw` imports of those very files, so no copy
 * is committed twice and nothing is fetched from another site. This module is used by the
 * page's loader, which runs only while the page is prerendered: the texts reach the browser in
 * the page's HTML and data, not in its JavaScript.
 *
 * SPELL_LICENSES is imported from its own file, not from the package's entry: the entry also
 * holds the worker and the engine's file URLs, which the page has no use for. (The package
 * exports only its entry, so the file is reached by its path.)
 */
import emacsCommands from '../../../../../libs/editor/src/emacs-commands.ts?raw';
import { MISSING_NOTICES, SPELL_LICENSES } from '../../../../../libs/spell-hunspell/src/licenses';

/** The adapter's notice files, by their path in the repository relative to this file. */
const NOTICE_FILES = import.meta.glob<string>('../../../../../libs/spell-hunspell/licenses/**/*', { query: '?raw', import: 'default', eager: true });
const ADAPTER = '../../../../../libs/spell-hunspell/';

export type LicenseGroup = 'spelling' | 'builtIn' | 'editor';

export interface LicenseNotice {
  /** Where the text is, as the entry names it (`licenses/dictionary-de/license`). */
  file: string;
  /** The text as written: shown as plain text. */
  text: string;
}

export interface LicenseEntry {
  id: string;
  group: LicenseGroup;
  name: string;
  version: string;
  /** What it is (English, from the adapter's data); null: the page's own words (`textKey`). */
  what: string | null;
  /** The licence it is used under (SPDX), and what its package declares when that says more. */
  license: string;
  declared: string | null;
  copyright: string;
  source: readonly string[];
  note: string | null;
  /** The texts to show; null: still missing ("to be added before release"). */
  notices: readonly LicenseNotice[] | null;
  /** The entry's description and note are the page's own, translated (`licenses.<textKey>.what`, `.note`). */
  textKey?: 'emacs';
}

/** The Emacs key bindings' notice, version and source, read from the comment that keeps it in emacs-commands.ts. */
export function emacsEntry(source: string = emacsCommands): LicenseEntry {
  const version = /@replit\/codemirror-emacs (\d+\.\d+\.\d+)/.exec(source)?.[1];
  const url = /\((MIT), (https:\/\/github\.com\/replit\/codemirror-emacs)[^)]*\)/.exec(source);
  const lines = source.split('\n').map((l) => l.replace(/^\s*\* ?/, ''));
  const start = lines.findIndex((l) => l.trim() === 'MIT License');
  const end = lines.findIndex((l, i) => i > start && l.trim() === 'THE SOFTWARE.');
  if (!version || !url || start < 0 || end < 0) throw new Error('emacs-commands.ts no longer holds the MIT notice of @replit/codemirror-emacs where the Licenses page reads it');
  const text = lines.slice(start, end + 1).join('\n');
  const copyright = lines.slice(start, end).find((l) => l.startsWith('Copyright')) ?? '';
  return {
    id: 'replit-codemirror-emacs',
    group: 'editor',
    name: '@replit/codemirror-emacs',
    version,
    what: null,
    license: url[1] ?? 'MIT',
    declared: null,
    copyright,
    source: [url[2] ?? ''],
    note: null,
    notices: [{ file: 'libs/editor/src/emacs-commands.ts', text }],
    textKey: 'emacs',
  };
}

/** Every entry of the page, in the order shown. Throws when a notice file the adapter lists is not there (the build fails). */
export function licenseEntries(files: Readonly<Record<string, string>> = NOTICE_FILES, emacsSource: string = emacsCommands): LicenseEntry[] {
  const spelling = SPELL_LICENSES.map((l): LicenseEntry => {
    const notices =
      l.notices?.map((file) => {
        const text = files[ADAPTER + file];
        if (text === undefined) throw new Error(`the notice ${file} of ${l.package} is not in libs/spell-hunspell`);
        return { file, text };
      }) ?? null;
    return {
      id: l.package.replace(/[^a-z0-9]+/gi, '-').toLowerCase(),
      group: l.kind === 'package' ? 'spelling' : 'builtIn',
      name: l.package,
      version: l.version,
      what: l.what,
      license: l.chosen,
      declared: l.declared === l.chosen ? null : l.declared,
      copyright: l.copyright,
      source: l.source,
      note: l.note ?? null,
      notices,
    };
  });
  return [...spelling, emacsEntry(emacsSource)];
}

/** The components whose notice text is still missing. */
export const missingNotices: readonly string[] = MISSING_NOTICES;
