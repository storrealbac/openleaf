export type MentionKind =
  | 'class'
  | 'pkg'
  | 'tikz'
  | 'pgf'
  | 'pgfplots'
  | 'theme'
  | 'colortheme'
  | 'fonttheme'
  | 'innertheme'
  | 'outertheme'
  | 'language'
  | 'bst'
  | 'input';

export interface Mention {
  kind: MentionKind;
  name: string;
  options: readonly string[];
}

const COMMANDS: Readonly<Record<string, MentionKind>> = {
  documentclass: 'class',
  LoadClass: 'class',
  LoadClassWithOptions: 'class',
  usepackage: 'pkg',
  RequirePackage: 'pkg',
  RequirePackageWithOptions: 'pkg',
  usetikzlibrary: 'tikz',
  usepgflibrary: 'pgf',
  usepgfplotslibrary: 'pgfplots',
  usetheme: 'theme',
  usecolortheme: 'colortheme',
  usefonttheme: 'fonttheme',
  useinnertheme: 'innertheme',
  useoutertheme: 'outertheme',
  setdefaultlanguage: 'language',
  setmainlanguage: 'language',
  setotherlanguage: 'language',
  setotherlanguages: 'language',
  bibliographystyle: 'bst',
  input: 'input',
  include: 'input',
  InputIfFileExists: 'input',
};

const BRACED = new RegExp(String.raw`\\(${Object.keys(COMMANDS).join('|')})\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}`, 'g');
const PLAIN_INPUT = /\\input\s+([A-Za-z0-9][A-Za-z0-9._+/-]*)/g;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._+/-]*$/;
const OPTION = /^[A-Za-z0-9][A-Za-z0-9._+/= -]*$/;

function uncommented(source: string): string {
  return source.replace(/(^|[^\\])%.*$/gm, '$1');
}

function optionsOf(body: string | undefined): string[] {
  if (!body) return [];
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  const take = (end: number): void => {
    const option = body.slice(start, end).replace(/\s+/g, ' ').replace(/ ?= ?/g, '=').trim();
    if (OPTION.test(option)) out.push(option);
    start = end + 1;
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) take(i);
  }
  take(body.length);
  return out;
}

export function mentions(source: string): Mention[] {
  const text = uncommented(source);
  const out: Mention[] = [];
  for (const m of text.matchAll(BRACED)) {
    const kind = COMMANDS[m[1] ?? ''];
    if (!kind) continue;
    const options = optionsOf(m[2]);
    for (const part of (m[3] ?? '').split(',')) {
      const name = part.trim();
      if (NAME.test(name)) out.push({ kind, name, options });
    }
  }
  for (const m of text.matchAll(PLAIN_INPUT)) {
    if (m[1]) out.push({ kind: 'input', name: m[1], options: [] });
  }
  return out;
}
