// Third-party notices: which npm packages end up in what the site ships, and where their
// licence and notice files are. Run by hand after a dependency changes, never by the build:
//
//   node apps/web/scripts/notices.ts
//
// It starts from the `dependencies` of apps/web, follows every workspace package it reaches
// (libs/*, packages/*) through their `dependencies`, and every npm package through its own
// `dependencies`, `optionalDependencies` (when installed) and required `peerDependencies`. It
// never counts `devDependencies`, and it skips the few runtime-listed packages that are build
// tools or run only while the public pages are prerendered (NOT_SHIPPED, each with its reason).
// Each package is found the way Node finds it (Bun's links under node_modules), and its
// name@version is checked against bun.lock. A package that ships no licence file gets the
// text listed in DOWNLOADED (kept in infra/release/licenses/, with its URL and SHA-256), if any.
//
// It writes three files, all text, all regenerated whole on every run:
//   - apps/web/app/features/spelling/third-party.generated.json: the packages, their declared
//     licence, repository, copyright lines and the paths of their licence files (the data the
//     Licenses page and infra/release/checks.mjs read);
//   - apps/web/app/features/spelling/third-party-texts.generated.ts: one `?raw` import per licence
//     file, so Vite reads the texts out of node_modules at build time and no copy is committed;
//   - infra/release/notices-report.md: packages with no licence file, and licences that need a
//     person to look at them (anything outside ALLOWED and the spell check's recorded licences).
//
// Node runs this file directly (type stripping): erasable syntax only, Node's own modules only.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const OUT_JSON = join(ROOT, 'apps/web/app/features/spelling/third-party.generated.json');
const OUT_TEXTS = join(ROOT, 'apps/web/app/features/spelling/third-party-texts.generated.ts');
const OUT_REPORT = join(ROOT, 'infra/release/notices-report.md');

/** Listed as runtime dependencies, but nothing of them reaches the browser. */
const NOT_SHIPPED: Readonly<Record<string, string>> = {
  '@lib/config': 'ESLint, TypeScript and Vitest settings; its Tailwind preset is our own CSS (AGPL-3.0, this repository)',
  '@lezer/generator': 'listed by libs/editor but imported by no file: a grammar build tool',
  '@react-router/node': 'used by React Router while the public pages are prerendered (ssr: false): no server ships',
  isbot: 'used by React Router’s default server entry while prerendering only',
  '@napi-rs/canvas': 'an optional dependency of pdfjs-dist for rendering in Node; the browser build never loads it',
};

/** Shipped as CSS that Tailwind copies into the stylesheet; their own dependencies are build tools. */
const CSS_ONLY: Readonly<Record<string, string>> = {
  tailwindcss: 'its preflight and utilities are compiled into the stylesheet; the compiler itself is a build tool',
  shadcn: 'only shadcn/tailwind.css is imported (libs/ui/src/styles/globals.css); the CLI is a build tool',
  'tw-animate-css': 'CSS imported by libs/ui/src/styles/globals.css',
};

/** Licences that need no further look (SPDX ids). */
const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'CC0-1.0', 'Unlicense', 'MPL-2.0', 'BlueOak-1.0.0']);
/** Recorded for the spell check in libs/spell-hunspell/src/licenses.ts (SPELL_LICENSES): reviewed there. */
const SPELL_REVIEWED = new Set(['hunspell-wasm', 'dictionary-de', 'dictionary-en', 'dictionary-en-gb', 'dictionary-es', 'dictionary-fr']);
/** Where to read the copyright line when the licence file names nobody (a file inside the package). */
const COPYRIGHT_FROM: Readonly<Record<string, string>> = {
  'pdfjs-dist': 'build/pdf.mjs',
};

/** Licences outside ALLOWED that were looked at, with the conclusion. */
const REVIEWED: Readonly<Record<string, string>> = {
  'codemirror-lang-latex': 'AGPL-3.0-or-later: compatible with the app\u2019s AGPL-3.0-only (the design chose it knowing this); its text is the AGPL-3.0 text the app ships anyway',
  'texlyre-busytex': 'AGPL-3.0-or-later: as above. Its JavaScript is not imported by the app; the engine the app loads is the WebAssembly build of the same project, listed with the TeX engine',
};

/**
 * Packages that ship no licence file, by name@version: the text downloaded from the project's own
 * repository (the owner's decision of 2026-11-30: text files only, each with its URL and SHA-256),
 * kept in infra/release/licenses/. Used only while the package itself has no licence file.
 */
const DOWNLOADED: Readonly<Record<string, { path: string; url: string; sha256: string }>> = {
  'react-remove-scroll-bar@2.3.8': {
    path: 'infra/release/licenses/react-remove-scroll-bar/LICENSE',
    // The repository has no tag for 2.3.8; the LICENSE file was added after 2.3.7 by this commit and is unchanged since.
    url: 'https://raw.githubusercontent.com/theKashey/react-remove-scroll-bar/7301c160fda44cb8cf2b9fdfde61efad35736196/LICENSE',
    sha256: 'a79aae0c0f21990d9d963bb3c5a79cdcea9a46f8523ba55c58d7fe776b6ebc84',
  },
};

/** Shown by entries of their own on the page (licenses.ts), so not again among the npm packages. */
const OWN_ENTRY: Readonly<Record<string, string>> = {
  'hunspell-wasm': 'spell check (SPELL_LICENSES)',
  'dictionary-de': 'spell check (SPELL_LICENSES)',
  'dictionary-en': 'spell check (SPELL_LICENSES)',
  'dictionary-en-gb': 'spell check (SPELL_LICENSES)',
  'dictionary-es': 'spell check (SPELL_LICENSES)',
  'dictionary-fr': 'spell check (SPELL_LICENSES)',
  '@replit/codemirror-emacs': 'editor (emacsEntry: the adapted commands and their MIT notice)',
  '@mathjax/src': 'formulas (libs/math MATH_LICENSES)',
  '@mathjax/mathjax-newcm-font': 'formulas (libs/math MATH_LICENSES: its Apache-2.0 text and the fonts’ GUST Font License)',
};

type Group = 'editor' | 'pdf' | 'tex' | 'spelling' | 'other';

interface PackageJson {
  name?: string;
  version?: string;
  description?: string;
  license?: string | { type?: string };
  licenses?: { type?: string }[];
  repository?: string | { url?: string; directory?: string };
  homepage?: string;
  author?: string | { name?: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

interface NoticeFile {
  /** Repository-relative path through Bun's store (node_modules/.bun/...). */
  path: string;
  kind: 'license' | 'notice';
}

interface ShippedPackage {
  name: string;
  version: string;
  description: string | null;
  /** As package.json declares it; null when it declares nothing. */
  license: string | null;
  repository: string | null;
  group: Group;
  /** Lines of the first licence file that state a copyright, joined; '' when none. */
  copyright: string;
  files: NoticeFile[];
  /** Why the page shows it elsewhere, when it does. */
  ownEntry: string | null;
  /** The conclusion of a person's look at a licence outside ALLOWED. */
  reviewed: string | null;
  cssOnly: string | null;
  /** Where its licence text was downloaded from (DOWNLOADED), when the package ships none. */
  downloaded: string | null;
  /** First workspace package or npm package that pulled it in. */
  via: string;
  inLockfile: boolean;
  attention: string | null;
}

function readJson(path: string): PackageJson {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageJson;
}

function posix(path: string): string {
  return path.split(sep).join('/');
}

/** Workspace packages by name. */
function workspace(): Map<string, string> {
  const map = new Map<string, string>();
  for (const area of ['apps', 'libs', 'packages', 'infra']) {
    const base = join(ROOT, area);
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const file = join(base, name, 'package.json');
      if (!existsSync(file)) continue;
      const pkg = readJson(file);
      if (pkg.name) map.set(pkg.name, join(base, name));
    }
  }
  return map;
}

/** Where Node would find `dep` from a package in `dir`: walk up, looking in node_modules. */
function resolveDep(dir: string, dep: string): string | null {
  let at = dir;
  for (;;) {
    const candidate = basename(at) === 'node_modules' ? join(at, dep) : join(at, 'node_modules', dep);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}

function declaredLicense(pkg: PackageJson): string | null {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type;
  if (Array.isArray(pkg.licenses)) {
    const types = pkg.licenses.map((l) => l.type).filter((t): t is string => typeof t === 'string');
    if (types.length > 0) return types.length === 1 ? (types[0] ?? null) : `(${types.join(' OR ')})`;
  }
  return null;
}

function repositoryOf(pkg: PackageJson): string | null {
  const raw = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (!raw) return pkg.homepage ?? null;
  let url = raw.trim();
  const shorthand = /^(github|gitlab|bitbucket):(.+)$/.exec(url);
  if (shorthand) url = `https://${shorthand[1]}.${shorthand[1] === 'bitbucket' ? 'org' : 'com'}/${shorthand[2]}`;
  else if (/^[\w.-]+\/[\w.-]+$/.test(url)) url = `https://github.com/${url}`;
  url = url.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://').replace(/^git@([^:]+):/, 'https://$1/').replace(/\.git$/, '');
  const directory = typeof pkg.repository === 'object' ? pkg.repository.directory : undefined;
  if (directory && /github\.com/.test(url)) url = `${url}/tree/HEAD/${directory}`;
  return url;
}

const LICENSE_FILE = /^(licen[cs]e|copying|unlicense)([.\-_].*)?$/i;
const NOTICE_FILE = /^(notice|copyright|thirdpartynotices|third-party-notices)([.\-_].*)?$/i;
const CODE_FILE = /\.(c?m?js|ts|json|html?)$/i;

function noticeFiles(dir: string): NoticeFile[] {
  const files: NoticeFile[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (CODE_FILE.test(name)) continue;
    const full = join(dir, name);
    if (!statSync(full).isFile()) continue;
    const kind = LICENSE_FILE.test(name) ? 'license' : NOTICE_FILE.test(name) ? 'notice' : null;
    if (kind) files.push({ path: posix(relative(ROOT, full)), kind });
  }
  return files;
}

/** The lines of a licence text that state a copyright (at most four). */
export function copyrightLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        /^(?:copyright|COPYRIGHT|Copyright)\s*(?:\(c\)|\(C\)|©|\d|[A-Z])|^(?:\(c\)|\(C\)|©)\s*\d/.test(l) &&
        !/^copyright (notice|holders?|owner|license|and license)/i.test(l) &&
        !/^copyright,/i.test(l) &&
        !/free software foundation/i.test(l) &&
        !/\[yyyy\]|\{yyyy\}|<year>/i.test(l),
    )
    .slice(0, 4)
    .join('\n');
}

/** The copyright line of the comment that opens a file listed in COPYRIGHT_FROM, marked with its file. */
function headerLine(dir: string, name: string): string {
  const file = COPYRIGHT_FROM[name];
  if (!file) return '';
  const head = readFileSync(join(dir, file), 'utf8').slice(0, 4000).replace(/^\s*\*\s?/gm, '');
  const line = copyrightLines(head).split('\n')[0];
  return line ? `${line} (from the licence header of ${file})` : '';
}

/** When the licence file names nobody: the package's author, marked as such. */
function authorLine(pkg: PackageJson): string {
  const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
  return author ? `Author (from package.json): ${author}` : '';
}

function groupOf(name: string): Group {
  if (/^@codemirror\/|^@lezer\/|^codemirror-lang-latex$|^@replit\/codemirror-|^y-codemirror\.next$|^crelt$|^style-mod$|^w3c-keyname$|^@marijn\//.test(name)) return 'editor';
  if (name === 'pdfjs-dist') return 'pdf';
  if (name === 'texlyre-busytex') return 'tex';
  if (SPELL_REVIEWED.has(name)) return 'spelling';
  return 'other';
}

/** Is every way through this SPDX expression a licence that needs no look? `OR`: one branch suffices. */
export function licenseAllowed(expr: string | null, allowed: ReadonlySet<string> = ALLOWED): boolean {
  if (!expr) return false;
  const text = expr.replace(/[()]/g, ' ').trim();
  const branches = text.split(/\s+OR\s+/i);
  return branches.some((branch) => branch.split(/\s+AND\s+/i).every((id) => allowed.has(id.trim())));
}

/**
 * Every name@version in bun.lock. The file is JSON with trailing commas; each entry of its
 * `packages` is an array whose first element is `name@version` (`name@workspace:<folder>` for a
 * workspace package, left out here).
 */
function lockfileKeys(): Set<string> {
  const text = readFileSync(join(ROOT, 'bun.lock'), 'utf8');
  const lock = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1')) as { packages: Record<string, unknown[]> };
  const keys = new Set<string>();
  for (const entry of Object.values(lock.packages)) {
    const id = entry[0];
    if (typeof id === 'string' && !id.includes('@workspace:')) keys.add(id);
  }
  return keys;
}

function main(): void {
  const ws = workspace();
  const lock = lockfileKeys();
  const lockHash = createHash('sha256').update(readFileSync(join(ROOT, 'bun.lock'))).digest('hex');
  const shipped = new Map<string, ShippedPackage>();
  const excluded = new Map<string, string>();
  const unresolved: string[] = [];
  const seenWorkspace = new Set<string>();

  const queue: { name: string; from: string; via: string; workspaceDeps: boolean }[] = [];
  const web = readJson(join(ROOT, 'apps/web/package.json'));
  for (const dep of Object.keys(web.dependencies ?? {})) queue.push({ name: dep, from: join(ROOT, 'apps/web'), via: '@app/web', workspaceDeps: true });

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    const { name, from, via } = item;
    if (NOT_SHIPPED[name]) {
      excluded.set(name, NOT_SHIPPED[name]);
      continue;
    }
    if (ws.has(name)) {
      if (seenWorkspace.has(name)) continue;
      seenWorkspace.add(name);
      const dir = ws.get(name) ?? '';
      const pkg = readJson(join(dir, 'package.json'));
      for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push({ name: dep, from: dir, via: name, workspaceDeps: true });
      continue;
    }
    const dir = resolveDep(from, name);
    if (!dir) {
      unresolved.push(`${name} (from ${via})`);
      continue;
    }
    const pkg = readJson(join(dir, 'package.json'));
    const version = pkg.version ?? '0.0.0';
    const key = `${name}@${version}`;
    if (shipped.has(key)) continue;
    const own = noticeFiles(dir);
    const fetched = own.length === 0 ? DOWNLOADED[key] : undefined;
    if (fetched && !existsSync(join(ROOT, fetched.path))) throw new Error(`${key}: ${fetched.path} is missing`);
    const files: NoticeFile[] = fetched ? [{ path: fetched.path, kind: 'license' }] : own;
    const first = files.find((f) => f.kind === 'license');
    const license = declaredLicense(pkg);
    const reviewed = SPELL_REVIEWED.has(name);
    let attention: string | null = null;
    // A package with an entry of its own gets its texts there (OWN_ENTRY), not from node_modules.
    if (OWN_ENTRY[name]) attention = null;
    else if (files.length === 0) attention = 'no licence or notice file in the package';
    else if (!first) attention = 'a notice file but no licence file';
    if (!reviewed && !REVIEWED[name] && !licenseAllowed(license)) attention = [attention, `licence ${license ?? '(none declared)'} is not in the allowed list`].filter(Boolean).join('; ');
    shipped.set(key, {
      name,
      version,
      description: pkg.description ?? null,
      license,
      repository: repositoryOf(pkg),
      group: groupOf(name),
      copyright: (first ? copyrightLines(readFileSync(join(ROOT, first.path), 'utf8')) : '') || headerLine(dir, name) || authorLine(pkg),
      files,
      ownEntry: OWN_ENTRY[name] ?? null,
      reviewed: REVIEWED[name] ?? null,
      cssOnly: CSS_ONLY[name] ?? null,
      downloaded: fetched ? `The package ships no licence file; its text was downloaded on 2026-11-30 from ${fetched.url} (sha256 ${fetched.sha256}).` : null,
      via,
      inLockfile: lock.has(key),
      attention,
    });
    if (CSS_ONLY[name]) continue;
    const required = Object.keys(pkg.dependencies ?? {});
    const optional = Object.keys(pkg.optionalDependencies ?? {});
    const peers = Object.keys(pkg.peerDependencies ?? {}).filter((p) => !pkg.peerDependenciesMeta?.[p]?.optional);
    for (const dep of required) queue.push({ name: dep, from: dir, via: name, workspaceDeps: false });
    for (const dep of [...optional, ...peers]) if (resolveDep(dir, dep)) queue.push({ name: dep, from: dir, via: name, workspaceDeps: false });
  }

  const packages = [...shipped.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const data = {
    $comment: 'Generated by apps/web/scripts/notices.ts from bun.lock and node_modules. Do not edit; run the script again.',
    lockfileSha256: lockHash,
    packages,
    excluded: [...excluded.entries()].map(([name, reason]) => ({ name, reason })).sort((a, b) => a.name.localeCompare(b.name)),
    unresolved,
  };
  writeFileSync(OUT_JSON, `${JSON.stringify(data, null, 2)}\n`);

  // One ?raw import per licence file of a package the page shows itself.
  const paths = [...new Set(packages.filter((p) => !p.ownEntry).flatMap((p) => p.files.map((f) => f.path)))].sort();
  const fromHere = posix(relative(dirname(OUT_TEXTS), ROOT));
  const lines = [
    '// Generated by apps/web/scripts/notices.ts. Do not edit; run `node apps/web/scripts/notices.ts` again.',
    '// Each import is a licence or notice file in node_modules, read by Vite at build time (`?raw`):',
    '// the texts are not copied into the repository. Imported only by licenses.ts, which only the',
    '// Licenses page’s loader (run while prerendering) and its story use.',
    ...paths.map((p, i) => `import t${i} from '${fromHere}/${p}?raw';`),
    '',
    '/** Licence and notice texts by their repository-relative path. */',
    'export const THIRD_PARTY_TEXTS: Readonly<Record<string, string>> = {',
    ...paths.map((p, i) => `  '${p}': t${i},`),
    '};',
    '',
  ];
  writeFileSync(OUT_TEXTS, lines.join('\n'));

  const needs = packages.filter((p) => p.attention);
  const byLicense = new Map<string, number>();
  for (const p of packages) byLicense.set(p.license ?? '(none)', (byLicense.get(p.license ?? '(none)') ?? 0) + 1);
  const report = [
    '# Third-party notices: report',
    '',
    'Written by `node apps/web/scripts/notices.ts` (do not edit by hand; run it again after any change to',
    `\`bun.lock\`). Lockfile SHA-256: \`${lockHash}\`.`,
    '',
    `Packages that ship: **${packages.length}** (${packages.filter((p) => p.ownEntry).length} of them shown by entries of their own on the page).`,
    '',
    '## Licences declared',
    '',
    '| Licence | Packages |',
    '|---|---:|',
    ...[...byLicense.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `| \`${l}\` | ${n} |`),
    '',
    '## Needs a look',
    '',
    needs.length === 0 ? 'Nothing.' : '| Package | Licence | Why | Pulled in by |',
    ...(needs.length === 0 ? [] : ['|---|---|---|---|', ...needs.map((p) => `| \`${p.name}@${p.version}\` | \`${p.license ?? '(none)'}\` | ${p.attention} | ${p.via} |`)]),
    '',
    '## Looked at and accepted',
    '',
    ...packages.filter((p) => p.reviewed).map((p) => `- \`${p.name}@${p.version}\`: ${p.reviewed}.`),
    '',
    '## Licence texts downloaded (the package ships none)',
    '',
    ...(packages.some((p) => p.downloaded) ? packages.filter((p) => p.downloaded).map((p) => `- \`${p.name}@${p.version}\`: \`${p.files[0]?.path ?? ''}\`. ${p.downloaded}`) : ['Nothing.']),
    '',
    '## Not counted',
    '',
    ...data.excluded.map((e) => `- \`${e.name}\`: ${e.reason}.`),
    ...Object.entries(CSS_ONLY).map(([n, r]) => `- \`${n}\` is counted, but its own dependencies are not: ${r}.`),
    '- Every `devDependencies` entry of every workspace package.',
    '',
    '## Not found in node_modules',
    '',
    unresolved.length === 0 ? 'Nothing.' : unresolved.map((u) => `- ${u}`).join('\n'),
    '',
    '## Not in bun.lock under that version',
    '',
    packages.filter((p) => !p.inLockfile).length === 0 ? 'Nothing.' : packages.filter((p) => !p.inLockfile).map((p) => `- \`${p.name}@${p.version}\``).join('\n'),
    '',
  ];
  writeFileSync(OUT_REPORT, report.join('\n'));
  console.log(`${packages.length} packages, ${paths.length} licence files, ${needs.length} need a look; wrote ${posix(relative(ROOT, OUT_JSON))}, ${posix(relative(ROOT, OUT_TEXTS))}, ${posix(relative(ROOT, OUT_REPORT))}`);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) main();
