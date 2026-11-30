import type { EngineSetting } from './engine';
/** The engines Openleaf compiles with. A project may still ask for LuaLaTeX: see EngineSetting and readEngine (engine.ts). */
export type EngineKind = 'pdflatex' | 'xelatex';
export type Tool = EngineKind | 'bibtex' | 'biber' | 'makeindex';
export type Severity = 'error' | 'warning' | 'info';
export interface Diagnostic { severity: Severity; file: string | null; line: number | null; message: string }
/** How a text file's characters are stored as bytes. A text file that is not UTF-8 is read as windows-1252, a superset of Latin-1. */
export type TextEncoding = 'utf-8' | 'windows-1252';
export interface ImportPlan {
  texts: ReadonlyMap<string, string>;
  /** Only for texts that are not UTF-8. */
  encodings: ReadonlyMap<string, TextEncoding>;
  binaries: ReadonlyMap<string, Uint8Array>;
  mainFile: string | null;
  /** What the project asks for, as its settings will hold it; readEngine gives the engine it is compiled with. */
  engine: EngineSetting;
  skipped: readonly string[];
}
/** What the planner sees after a tool ran: every project and aux file as it now stands. */
export interface RunObservation { tool: Tool; exitCode: number; log: string; files: ReadonlyMap<string, Uint8Array> }
export interface CompilePlan { readonly engine: EngineKind; readonly mainFile: string; readonly memory: unknown }
