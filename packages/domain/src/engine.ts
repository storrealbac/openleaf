import type { EngineKind } from './types';

/** The engines Openleaf compiles with, in the order the app lists them. */
export const ENGINE_KINDS: readonly EngineKind[] = ['pdflatex', 'xelatex'];

/**
 * How a project's settings hold a request for LuaLaTeX, which Openleaf does
 * not offer. Projects saved before LuaLaTeX was removed hold it (in this
 * browser's storage and in Drive files), and an imported project that asks for
 * LuaLaTeX is stored with it, so the request survives until the person chooses
 * an engine. It is compiled with XeLaTeX (see readEngine).
 */
export const LUALATEX_SETTING = 'lualatex';

/** What a project's settings hold: an engine Openleaf offers, or a request for LuaLaTeX. */
export type EngineSetting = EngineKind | typeof LUALATEX_SETTING;

/** What a stored or written engine name means for a compile. */
export interface EngineReading {
  /** The engine the project is compiled with. */
  engine: EngineKind;
  /** The project asks for LuaLaTeX, which Openleaf does not offer: it is compiled with XeLaTeX instead. */
  replaced: boolean;
  /** The value the project's settings keep (the request as stored, never rewritten by reading). */
  setting: EngineSetting;
}

/**
 * Every name that asks for LuaTeX: the programs of TeX Live (LuaLaTeX, plain
 * LuaTeX, LuaHBTeX and their LaTeX formats, LuaJITTeX), as a `% !TEX program`
 * line, a latexmkrc or a project's stored settings name them.
 */
const LUA_NAMES: ReadonlySet<string> = new Set(['lualatex', 'luatex', 'luahbtex', 'luahblatex', 'luajittex', 'luajitlatex']);

/**
 * The one reading of an engine name, wherever it comes from: a project's
 * stored settings (written by any earlier version), a `% !TEX program = …`
 * line, a latexmkrc, a template's metadata. Case and surrounding spaces do not
 * matter, nor a `-dev` suffix (TeX Live's development formats).
 *
 * - `pdflatex` and `xelatex` are read as themselves.
 * - Any name of LuaTeX gives XeLaTeX, the closest engine (both read system
 *   fonts through fontspec), with `replaced` set; the setting stays
 *   LUALATEX_SETTING, so reading never rewrites what is stored.
 * - Anything else is not an engine name: null, and each caller keeps what it
 *   did before LuaLaTeX was removed (a project document with such settings is
 *   not one; a magic comment naming it is ignored).
 */
export function readEngine(value: EngineSetting): EngineReading;
export function readEngine(value: unknown): EngineReading | null;
export function readEngine(value: unknown): EngineReading | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase().replace(/-dev$/, '');
  if (name === 'pdflatex' || name === 'xelatex') return { engine: name, replaced: false, setting: name };
  if (LUA_NAMES.has(name)) return { engine: 'xelatex', replaced: true, setting: LUALATEX_SETTING };
  return null;
}
