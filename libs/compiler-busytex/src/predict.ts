import { mentions, type Mention, type MentionKind } from './mentions';
import type { TexEngine, TreeClient } from './tree-client';

export interface PackagePrefetch {
  version: string;
  paths: readonly string[];
  sets: readonly (readonly number[])[];
  keys: Readonly<Record<string, readonly number[]>>;
}

export const ENGINE_COLUMN: Readonly<Record<TexEngine, number>> = { pdflatex: 0, xelatex: 1, lualatex: 2 };
export const NOT_RECORDED = -1;

const TEX_FORMAT = 26;
const BST_FORMAT = 7;
const MAX_ROUNDS = 6;
const MAX_SCANNED_FILES = 200;
const MAX_SCANNED_BYTES = 512 * 1024;
const SOURCE = /\.(?:tex|sty|cls|ltx|def|cfg|clo|ldf|tikz|pgf|bbx|cbx|lbx)$/i;

const FILE_NAMES: Readonly<Record<MentionKind, (name: string) => readonly [string, number][]>> = {
  class: (n) => [[`${n}.cls`, TEX_FORMAT]],
  pkg: (n) => [[`${n}.sty`, TEX_FORMAT]],
  tikz: (n) => [[`tikzlibrary${n}.code.tex`, TEX_FORMAT], [`pgflibrary${n}.code.tex`, TEX_FORMAT]],
  pgf: (n) => [[`pgflibrary${n}.code.tex`, TEX_FORMAT]],
  pgfplots: (n) => [[`tikzlibrarypgfplots.${n}.code.tex`, TEX_FORMAT]],
  theme: (n) => [[`beamertheme${n}.sty`, TEX_FORMAT]],
  colortheme: (n) => [[`beamercolortheme${n}.sty`, TEX_FORMAT]],
  fonttheme: (n) => [[`beamerfonttheme${n}.sty`, TEX_FORMAT]],
  innertheme: (n) => [[`beamerinnertheme${n}.sty`, TEX_FORMAT]],
  outertheme: (n) => [[`beameroutertheme${n}.sty`, TEX_FORMAT]],
  language: (n) => [[`gloss-${n}.ldf`, TEX_FORMAT]],
  bst: (n) => [[`${n}.bst`, BST_FORMAT]],
  input: (n) => [[n, TEX_FORMAT]],
};

export function isSourcePath(path: string): boolean {
  return SOURCE.test(path);
}

export function keyOf(mention: Mention): string {
  return `${mention.kind}:${mention.name}`;
}

export interface Prediction {
  paths: string[];
  unknown: [string, number][];
}

export function predict(
  data: PackagePrefetch,
  found: readonly Mention[],
  engine: TexEngine,
  classOptions: readonly string[],
  seen: Set<string>,
): Prediction {
  const column = ENGINE_COLUMN[engine];
  const paths = new Set<string>();
  const unknown: [string, number][] = [];
  const present: string[] = [];
  const add = (key: string): boolean => {
    const set = data.keys[key]?.[column];
    if (set === undefined || set === NOT_RECORDED) return false;
    for (const i of data.sets[set] ?? []) {
      const path = data.paths[i];
      if (path !== undefined) paths.add(path);
    }
    return true;
  };
  for (const mention of found) {
    const base = keyOf(mention);
    const options = mention.kind === 'pkg' ? [...mention.options, ...classOptions] : mention.options;
    const keys = [base, ...options.map((o) => `${base}[${o}]`)];
    for (const key of keys) {
      if (seen.has(key)) continue;
      seen.add(key);
      const known = add(key);
      if (known) present.push(key);
      else if (key === base) unknown.push(...FILE_NAMES[mention.kind](mention.name));
    }
  }
  const all = [...seen];
  for (const a of present) {
    for (const b of all) {
      if (a !== b) add(a < b ? `${a}&${b}` : `${b}&${a}`);
    }
  }
  return { paths: [...paths], unknown };
}

const decoder = new TextDecoder();

export async function prefetchMentioned(
  tree: TreeClient,
  data: PackagePrefetch,
  files: readonly [string, Uint8Array][],
  engine: TexEngine,
  always: readonly string[],
): Promise<void> {
  const project = new Set(files.map(([path]) => path.slice(path.lastIndexOf('/') + 1).toLowerCase()));
  const seen = new Set<string>();
  const scanned = new Set<string>();
  let texts = files.filter(([path, bytes]) => isSourcePath(path) && bytes.byteLength <= MAX_SCANNED_BYTES).map(([, bytes]) => decoder.decode(bytes));
  const sourceMentions = texts.flatMap(mentions);
  const classOptions = [...new Set(sourceMentions.filter((m) => m.kind === 'class').flatMap((m) => m.options))];
  let found = sourceMentions;
  let wanted = [...always];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const { paths, unknown } = predict(data, found, engine, classOptions, seen);
    const next: string[] = [];
    for (const [name, format] of unknown) {
      if (project.has(name.toLowerCase()) || project.has(`${name}.tex`.toLowerCase())) continue;
      const path = tree.resolve(name, format, engine);
      if (path && !scanned.has(path) && scanned.size < MAX_SCANNED_FILES) {
        scanned.add(path);
        next.push(path);
      }
    }
    wanted.push(...paths, ...next);
    if (wanted.length === 0) return;
    await tree.prefetchOptional(wanted);
    wanted = [];
    texts = [];
    for (const path of next) {
      const bytes = tree.held(path);
      if (bytes && isSourcePath(path) && bytes.byteLength <= MAX_SCANNED_BYTES) texts.push(decoder.decode(bytes));
    }
    if (texts.length === 0) return;
    found = texts.flatMap(mentions);
  }
}
