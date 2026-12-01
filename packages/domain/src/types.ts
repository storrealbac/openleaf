export type EngineKind = 'pdflatex' | 'xelatex' | 'lualatex';
export type Tool = EngineKind | 'bibtex' | 'biber' | 'makeindex';
export type Severity = 'error' | 'warning' | 'info';
export interface Diagnostic { severity: Severity; file: string | null; line: number | null; message: string }
export type TextEncoding = 'utf-8' | 'windows-1252';
export interface ImportPlan {
  texts: ReadonlyMap<string, string>;
  encodings: ReadonlyMap<string, TextEncoding>;
  binaries: ReadonlyMap<string, Uint8Array>;
  mainFile: string | null;
  engine: EngineKind;
  skipped: readonly string[];
}
export interface RunObservation { tool: Tool; exitCode: number; log: string; files: ReadonlyMap<string, Uint8Array> }
export interface CompilePlan { readonly engine: EngineKind; readonly mainFile: string; readonly memory: unknown }
