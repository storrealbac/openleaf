import { readEngine, type EngineReading } from './engine';
import type { EngineKind } from './types';

const DOCUMENTCLASS = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{\s*([^}\s]+)\s*\}/;
const DOCUMENTCLASS_ANY = /\\documentclass(?![A-Za-z])/;
/** Classes whose documents are parts of a larger one, ranked after real main files. */
const PART_CLASSES = new Set(['subfiles', 'standalone']);
const XELATEX_PACKAGES = new Set(['fontspec', 'xecjk', 'polyglossia', 'ctex']);
/** Packages that only LuaTeX loads: a project using them asks for LuaLaTeX. */
const LUATEX_PACKAGES = new Set(['luacode', 'luatextra', 'luaotfload']);
const PDFLATEX = readEngine('pdflatex');
const XELATEX = readEngine('xelatex');
/** What a document that needs LuaTeX (\directlua, luacode) asks for: read like `% !TEX program = lualatex`. */
const ASKS_FOR_LUALATEX = readEngine('lualatex');

/** Removes `%` comments, keeping `\%`. */
export function stripTexComments(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') i++;
        else if (line[i] === '%') return line.slice(0, i);
      }
      return line;
    })
    .join('\n');
}

/**
 * Only .tex files with an uncommented \documentclass qualify. Ranking: main.tex
 * at the root, then root files, then the shortest path, then alphabetical.
 * Files of class subfiles or standalone rank after all others.
 */
export function detectMainFile(texts: ReadonlyMap<string, string>): string | null {
  const candidates: { path: string; part: boolean }[] = [];
  for (const [path, text] of texts) {
    if (!/\.tex$/i.test(path)) continue;
    const body = stripTexComments(text);
    if (!DOCUMENTCLASS_ANY.test(body)) continue;
    const cls = DOCUMENTCLASS.exec(body)?.[1] ?? '';
    candidates.push({ path, part: PART_CLASSES.has(cls) });
  }
  const rank = (c: { path: string; part: boolean }) => [
    c.part ? 1 : 0,
    c.path === 'main.tex' ? 0 : 1,
    c.path.includes('/') ? 1 : 0,
    c.path.length,
  ];
  candidates.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) {
      const d = (ra[i] ?? 0) - (rb[i] ?? 0);
      if (d !== 0) return d;
    }
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  return candidates[0]?.path ?? null;
}

/**
 * Precedence: latexmkrc, then `% !TEX program = ...` in the main file, then the
 * packages the main file and its \input files load, else pdflatex. Every engine
 * name goes through readEngine: a project that asks for LuaLaTeX (by any of
 * its names, by `$pdf_mode = 4`, or by needing LuaTeX: \directlua, luacode)
 * reads as XeLaTeX with `replaced` set. A name readEngine does not know is
 * ignored, as before, and detection goes on to the next source.
 */
export function detectEngine(texts: ReadonlyMap<string, string>, mainFile: string): EngineReading {
  const rc = texts.get('latexmkrc') ?? texts.get('.latexmkrc');
  if (rc !== undefined) {
    const fromRc = engineFromLatexmkrc(rc);
    if (fromRc) return fromRc;
  }

  const main = texts.get(mainFile);
  if (main === undefined) return PDFLATEX;

  const magic = /^\s*%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*([A-Za-z]+)/im.exec(main);
  const program = magic ? readEngine(magic[1] ?? '') : null;
  if (program) return program;

  const source = collectSources(texts, mainFile);
  if (/\\directlua\b/.test(source) || usesPackage(source, LUATEX_PACKAGES)) return ASKS_FOR_LUALATEX;
  if (usesPackage(source, XELATEX_PACKAGES)) return XELATEX;
  if (/^ctex/i.test(DOCUMENTCLASS.exec(source)?.[1] ?? '')) return XELATEX;
  return PDFLATEX;
}

/** null for pdflatex. */
export function latexmkrcFor(engine: EngineKind): string | null {
  switch (engine) {
    case 'pdflatex':
      return null;
    case 'xelatex':
      return '# Written by Openleaf: compile with XeLaTeX.\n$pdf_mode = 5;\n';
  }
}

function engineFromLatexmkrc(rc: string): EngineReading | null {
  const body = rc
    .split('\n')
    .map((l) => l.replace(/#.*$/, ''))
    .join('\n');
  const modes = [...body.matchAll(/\$pdf_mode\s*=\s*(\d+)/g)];
  const mode = modes.at(-1)?.[1];
  // $pdf_mode 4 is latexmk's LuaLaTeX mode.
  if (mode === '4') return ASKS_FOR_LUALATEX;
  if (mode === '5') return XELATEX;
  if (mode === '1') return PDFLATEX;
  const cmd = [...body.matchAll(/\$pdflatex\s*=\s*['"]\s*([A-Za-z]+)/g)].at(-1)?.[1];
  return cmd ? readEngine(cmd) : null;
}

/** The main file and every file it \input s or \include s, comments removed. */
function collectSources(texts: ReadonlyMap<string, string>, mainFile: string): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  const visit = (path: string) => {
    if (seen.has(path)) return;
    const text = texts.get(path);
    if (text === undefined) return;
    seen.add(path);
    const body = stripTexComments(text);
    parts.push(body);
    for (const m of body.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
      const name = (m[1] ?? '').trim().replace(/^\.\//, '');
      visit(texts.has(name) ? name : `${name}.tex`);
    }
  };
  visit(mainFile);
  return parts.join('\n');
}

function usesPackage(source: string, names: ReadonlySet<string>): boolean {
  for (const m of source.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
    for (const pkg of (m[1] ?? '').split(',')) if (names.has(pkg.trim().toLowerCase())) return true;
  }
  return false;
}
