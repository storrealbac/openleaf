import appLicense from '../../../../../LICENSE?raw';
import emacsCommands from '../../../../../libs/editor/src/emacs-commands.ts?raw';
import { MATH_LICENSES } from '../../../../../libs/math/src/licenses';
import { SPELL_LICENSES } from '../../../../../libs/spell-hunspell/src/licenses';
import { COMPONENTS, type ComponentNotice, type NoticeRef } from './components';
import thirdParty from './third-party.generated.json';
import { THIRD_PARTY_TEXTS } from './third-party-texts.generated';

const NOTICE_FILES = import.meta.glob<string>('../../../../../libs/spell-hunspell/licenses/**/*', { query: '?raw', import: 'default', eager: true });
const ADAPTER = '../../../../../libs/spell-hunspell/';
const MATH_FILES = import.meta.glob<string>('../../../../../libs/math/licenses/**/*', { query: '?raw', import: 'default', eager: true });
const MATH = '../../../../../libs/math/';
const RELEASE_FILES = import.meta.glob<string>('../../../../../infra/release/licenses/**/*', { query: '?raw', import: 'default', eager: true });
const ROOT = '../../../../../';

export const LICENSE_GROUPS = ['app', 'editor', 'pdf', 'tex', 'spelling', 'builtIn', 'other'] as const;
export type LicenseGroup = (typeof LICENSE_GROUPS)[number];

export interface LicenseNotice {
  file: string;
  text: string | null;
  textId: string | null;
}

export interface LicenseEntry {
  id: string;
  group: LicenseGroup;
  name: string;
  version: string;
  what: string | null;
  license: string;
  declared: string | null;
  copyright: string;
  source: readonly string[];
  note: string | null;
  notices: readonly LicenseNotice[] | null;
  links: readonly string[];
  textKey?: 'emacs' | 'app' | 'texlive' | 'templates';
}

export interface SharedText {
  id: string;
  license: string;
  ordinal: number;
  of: number;
  text: string;
  usedBy: readonly string[];
}

export interface LicensesData {
  entries: LicenseEntry[];
  texts: SharedText[];
  missing: string[];
}

interface ThirdPartyPackage {
  name: string;
  version: string;
  description: string | null;
  license: string | null;
  repository: string | null;
  group: 'editor' | 'pdf' | 'tex' | 'spelling' | 'other';
  copyright: string;
  files: { path: string; kind: 'license' | 'notice' }[];
  ownEntry: string | null;
  reviewed: string | null;
  cssOnly: string | null;
  downloaded?: string | null;
}

const NPM_NOTES: Readonly<Record<string, string>> = {
  'pdfjs-dist':
    'Only its display layer (build/pdf.mjs) and its worker (build/pdf.worker.min.mjs) are in the build. The package’s CMaps, standard fonts and WebAssembly image decoders are not: the viewer sets no cMapUrl, standardFontDataUrl or wasmUrl (libs/pdf-viewer/src/documents.ts).',
  'texlyre-busytex': 'Its JavaScript is not part of the build; the engine the app loads is the WebAssembly build of the same project, listed with the TeX engine.',
  'lucide-react': 'The interface’s icons.',
};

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
    notices: [{ file: 'libs/editor/src/emacs-commands.ts', text, textId: null }],
    links: [],
    textKey: 'emacs',
  };
}

function idOf(text: string): string {
  return text.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
}

type PackageLicense = (typeof SPELL_LICENSES)[number] | (typeof MATH_LICENSES)[number];

function spellEntries(files: Readonly<Record<string, string>>): LicenseEntry[] {
  return packageEntries(SPELL_LICENSES, files, ADAPTER, 'libs/spell-hunspell', (l) => (l.kind === 'package' ? 'spelling' : 'builtIn'));
}

function mathEntries(files: Readonly<Record<string, string>>): LicenseEntry[] {
  return packageEntries(MATH_LICENSES, files, MATH, 'libs/math', () => 'editor');
}

function packageEntries(list: readonly PackageLicense[], files: Readonly<Record<string, string>>, base: string, where: string, groupOf: (l: PackageLicense) => LicenseGroup): LicenseEntry[] {
  return list.map((l): LicenseEntry => {
    const notices =
      l.notices?.map((file): LicenseNotice => {
        const text = files[base + file];
        if (text === undefined) throw new Error(`the notice ${file} of ${l.package} is not in ${where}`);
        return { file, text, textId: null };
      }) ?? null;
    return {
      id: idOf(l.package),
      group: groupOf(l),
      name: l.package,
      version: l.version,
      what: l.what,
      license: l.chosen,
      declared: l.declared === l.chosen ? null : l.declared,
      copyright: l.copyright,
      source: l.source,
      note: l.note ?? null,
      notices,
      links: [],
    };
  });
}

function npmEntries(packages: readonly ThirdPartyPackage[], texts: Readonly<Record<string, string>>): LicenseEntry[] {
  return packages
    .filter((p) => !p.ownEntry)
    .map((p): LicenseEntry => {
      const notices = p.files.map((f): LicenseNotice => {
        const text = texts[f.path];
        if (text === undefined) throw new Error(`the licence file ${f.path} of ${p.name} is not in third-party-texts.generated.ts: run node apps/web/scripts/notices.ts`);
        return { file: f.path.replace(/^node_modules\/\.bun\/[^/]+\/node_modules\//, ''), text, textId: null };
      });
      const note = [NPM_NOTES[p.name], p.cssOnly ? `Shipped as CSS: ${p.cssOnly}.` : null, p.downloaded ?? null].filter(Boolean).join(' ');
      return {
        id: idOf(`${p.name}-${p.version}`),
        group: p.group === 'spelling' ? 'other' : p.group,
        name: p.name,
        version: p.version,
        what: p.description,
        license: p.license ?? 'not declared',
        declared: null,
        copyright: p.copyright,
        source: p.repository ? [p.repository] : [],
        note: note || null,
        notices: notices.length > 0 ? notices : null,
        links: [],
      };
    });
}

function refText(ref: NoticeRef, packages: readonly ThirdPartyPackage[], texts: Readonly<Record<string, string>>): LicenseNotice {
  if (ref.from === 'npm') {
    const pkg = packages.find((p) => p.name === ref.package);
    const file = pkg?.files.find((f) => f.path.endsWith(`/${ref.file}`));
    const text = file ? texts[file.path] : undefined;
    if (!file || text === undefined) throw new Error(`the licence file ${ref.file} of ${ref.package} is not in third-party.generated.json: run node apps/web/scripts/notices.ts`);
    return { file: `${ref.package}/${ref.file}`, text, textId: null };
  }
  const text =
    ref.path === 'LICENSE'
      ? appLicense
      : ref.path.startsWith('libs/spell-hunspell/')
        ? NOTICE_FILES[ROOT + ref.path]
        : RELEASE_FILES[ROOT + ref.path];
  if (text === undefined) throw new Error(`the licence text ${ref.path} is not in the repository`);
  return { file: ref.path, text, textId: null };
}

function componentEntry(c: ComponentNotice, packages: readonly ThirdPartyPackage[], texts: Readonly<Record<string, string>>): LicenseEntry {
  return {
    id: c.id,
    group: c.group,
    name: c.name,
    version: c.version,
    what: c.what,
    license: c.license,
    declared: null,
    copyright: c.copyright,
    source: c.source,
    note: c.note,
    notices: c.notices === null ? null : c.notices.map((r) => refText(r, packages, texts)),
    links: c.links ?? [],
    ...(c.textKey ? { textKey: c.textKey } : {}),
  };
}

export function licenseEntries(
  files: Readonly<Record<string, string>> = NOTICE_FILES,
  emacsSource: string = emacsCommands,
  packages: readonly ThirdPartyPackage[] = thirdParty.packages as ThirdPartyPackage[],
  texts: Readonly<Record<string, string>> = THIRD_PARTY_TEXTS,
  mathFiles: Readonly<Record<string, string>> = MATH_FILES,
): LicenseEntry[] {
  const all = [
    ...COMPONENTS.map((c) => componentEntry(c, packages, texts)),
    emacsEntry(emacsSource),
    ...mathEntries(mathFiles),
    ...npmEntries(packages, texts),
    ...spellEntries(files),
  ];
  const order = (e: LicenseEntry) => LICENSE_GROUPS.indexOf(e.group);
  return all.map((e, i) => ({ e, i })).sort((a, b) => order(a.e) - order(b.e) || a.i - b.i).map(({ e }) => e);
}

export function isCopyrightLine(line: string): boolean {
  const l = line.trim().replace(/^[*#/\s]+/, '');
  return (
    (/^(?:copyright|COPYRIGHT|Copyright)\s*(?:\(c\)|\(C\)|©|\d|[A-Z])|^(?:\(c\)|\(C\)|©)\s*\d/.test(l) &&
      !/^copyright (notice|holders?|owner|license|and license)/i.test(l) &&
      !/free software foundation/i.test(l) &&
      !/\[yyyy\]|\{yyyy\}|<year>/i.test(l)) ||
    /^all rights reserved\.?$/i.test(l)
  );
}

export function withoutCopyright(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => !isCopyrightLine(l))
    .join('\n')
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n')
    .replace(/^\s*\n/, '')
    .replace(/\n\s*$/, '');
}

export function textKey(text: string): string {
  return withoutCopyright(text).replace(/\s+/g, ' ').trim();
}

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function licensePage(entries: readonly LicenseEntry[] = licenseEntries()): LicensesData {
  const users = new Map<string, { text: string; licenses: string[]; names: string[] }>();
  for (const entry of entries) {
    for (const notice of entry.notices ?? []) {
      if (notice.text === null) continue;
      const key = textKey(notice.text);
      const user = users.get(key) ?? { text: notice.text, licenses: [], names: [] };
      user.licenses.push(entry.license);
      if (!user.names.includes(entry.name)) user.names.push(entry.name);
      users.set(key, user);
    }
  }
  const shared = new Map<string, SharedText>();
  const perLicense = new Map<string, number>();
  for (const [key, user] of users) {
    if (user.licenses.length < 2) continue;
    const counts = new Map<string, number>();
    for (const l of user.licenses) counts.set(l, (counts.get(l) ?? 0) + 1);
    const license = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
    const ordinal = (perLicense.get(license) ?? 0) + 1;
    perLicense.set(license, ordinal);
    shared.set(key, { id: `text-${hash(key)}`, license, ordinal, of: 0, text: withoutCopyright(user.text), usedBy: user.names });
  }
  for (const s of shared.values()) s.of = perLicense.get(s.license) ?? 1;
  const pageEntries = entries.map((entry) => ({
    ...entry,
    notices:
      entry.notices?.map((n): LicenseNotice => {
        const s = n.text === null ? undefined : shared.get(textKey(n.text));
        return s ? { file: n.file, text: null, textId: s.id } : n;
      }) ?? null,
  }));
  const texts = [...shared.values()].sort((a, b) => a.license.localeCompare(b.license) || a.ordinal - b.ordinal);
  return { entries: pageEntries, texts, missing: entries.filter((e) => e.notices === null).map((e) => e.name) };
}
