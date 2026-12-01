// What the compile slice shows the rest of the application: the state a session reports and
// the choices it compiles with. @core/application re-exports both from src/index.ts.
import type { Diagnostic } from '@core/domain';

export type CompileState =
  | { status: 'idle' }
  /** `pdf`: the one shown meanwhile, after a stop took the engine with it; null before the first compile. */
  | { status: 'loading-engine'; loadedBytes: number; totalBytes: number | null; pdf: Uint8Array | null }
  | { status: 'compiling'; pass: number; pdf: Uint8Array | null }
  /**
   * The compile was stopped (ProjectSession.stopCompile): not an error, and not a finished compile. `pdf` is the one
   * shown when it was stopped; pdfFresh: it is a pass of the stopped compile, else an earlier compile's, or there is none.
   */
  | { status: 'stopped'; pdf: Uint8Array | null; pdfFresh: boolean }
  | { status: 'done'; outcome: 'ok' | 'latex-error' | 'no-main-file' | 'network-error'; pdf: Uint8Array | null;
      /** True when the PDF shown was written by this compile; false when it is kept from an earlier one, or there is none. */
      pdfFresh: boolean;
      synctex: Uint8Array | null; diagnostics: readonly Diagnostic[]; log: string; passes: number; ms: number;
      /** With network-error: what did not arrive is a part of the app itself (CompilerNetworkError.appPartMissing). */
      appPartMissing?: true };
/** How this device compiles this project (M4d). Both false by default: a compile goes on past errors, and reads images. */
export interface CompileChoices { stopOnFirstError: boolean; draft: boolean }
